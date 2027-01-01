import type { Schedule } from "@prisma/client";
import { db } from "@/lib/db";
import { getCurrentWibPeriod } from "@/lib/account-presets";

export interface ExecutedAutoTransferInfo {
  scheduleId: number;
  userId: string;
  name: string;
  fromAccount: string;
  toAccount: string;
  amount: number;
  dayOfMonth: number;
  effectiveDay: number;
  periodKey: string;
  transferType: "internal" | "external";
  category: string;
}

function toWibPeriodKey(date: Date): string {
  const wib = new Date(date.getTime() + 7 * 3600_000);
  const year = wib.getUTCFullYear();
  const month = String(wib.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

async function runScheduleAtomic(
  schedule: Schedule,
  periodKey: string,
  year: number,
  month: number,
  effectiveDay: number,
  requireActive = true
): Promise<ExecutedAutoTransferInfo | null> {
  const transferType: "internal" | "external" =
    schedule.transferType === "external" ? "external" : "internal";
  const txCategory =
    transferType === "internal"
      ? ["Top Up & Tabungan", "Investasi & Saham"].includes(schedule.category)
        ? schedule.category
        : "Top Up & Tabungan"
      : schedule.category || "Tagihan";
  const txDate = new Date(Date.UTC(year, month - 1, effectiveDay));

  const didRun = await db.$transaction(async (tx) => {
    const claim = await tx.schedule.updateMany({
      where: {
        id: schedule.id,
        ...(requireActive ? { active: true } : {}),
        OR: [{ lastRunPeriod: null }, { lastRunPeriod: { not: periodKey } }],
      },
      data: {
        lastRunPeriod: periodKey,
        lastRun: new Date(),
      },
    });
    if (claim.count === 0) return false;

    const fromAcc = schedule.fromAccount.trim();
    const toAcc = schedule.toAccount.trim();
    const isDefaultInternalName = schedule.name === `${fromAcc} → ${toAcc}`;
    const isDefaultExternalName =
      schedule.name.toLowerCase() === `transfer ke ${toAcc.toLowerCase()}`;

    await tx.transaction.create({
      data: {
        userId: schedule.userId,
        description:
          transferType === "internal"
            ? isDefaultInternalName
              ? `Auto TF: ${fromAcc} → ${toAcc}`
              : `Auto TF: ${schedule.name} (${fromAcc} → ${toAcc})`
            : isDefaultExternalName
              ? `Auto TF: Transfer ke ${toAcc}`
              : `Auto TF: ${schedule.name} (ke ${toAcc})`,
        amount: schedule.amount,
        type: "expense",
        account: fromAcc,
        category: txCategory,
        date: txDate,
      },
    });

    if (transferType === "internal" && toAcc && toAcc !== fromAcc) {
      await tx.transaction.create({
        data: {
          userId: schedule.userId,
          description: isDefaultInternalName
            ? `Auto TF Masuk: ${fromAcc} → ${toAcc}`
            : `Auto TF Masuk: ${schedule.name} (dari ${fromAcc})`,
          amount: schedule.amount,
          type: "income",
          account: toAcc,
          category: txCategory,
          date: txDate,
        },
      });
    }

    return true;
  });

  if (!didRun) return null;

  return {
    scheduleId: schedule.id,
    userId: schedule.userId,
    name: schedule.name,
    fromAccount: schedule.fromAccount,
    toAccount: schedule.toAccount,
    amount: schedule.amount,
    dayOfMonth: schedule.dayOfMonth,
    effectiveDay,
    periodKey,
    transferType,
    category: txCategory,
  };
}

/**
 * Menjalankan semua jadwal Auto Transfer aktif yang sudah jatuh tanggalnya pada bulan berjalan (WIB)
 * dan belum dieksekusi di periode ini. Idempotent via atomic claim pada `lastRunPeriod`.
 */
export async function executeDueAutoTransfers(
  userId?: string
): Promise<ExecutedAutoTransferInfo[]> {
  const { periodKey, year, month, day } = getCurrentWibPeriod();
  const lastDayOfCurrentMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const schedules = await db.schedule.findMany({
    where: {
      ...(userId ? { userId } : {}),
      active: true,
      OR: [{ lastRunPeriod: null }, { lastRunPeriod: { not: periodKey } }],
    },
    orderBy: { dayOfMonth: "asc" },
  });

  const executed: ExecutedAutoTransferInfo[] = [];

  for (const s of schedules) {
    const effectiveDay = Math.min(Math.max(1, s.dayOfMonth), lastDayOfCurrentMonth);
    if (day < effectiveDay) continue;

    // Guard data lama: jika pernah jalan di bulan ini walau lastRunPeriod masih null
    if (!s.lastRunPeriod && s.lastRun && toWibPeriodKey(s.lastRun) === periodKey) {
      continue;
    }

    try {
      const result = await runScheduleAtomic(s, periodKey, year, month, effectiveDay, true);
      if (result) executed.push(result);
    } catch (err) {
      console.error(`[AutoTransfer] Gagal eksekusi jadwal #${s.id} (${s.name}):`, err);
    }
  }

  return executed;
}

/**
 * Menjalankan satu jadwal Auto Transfer sekarang untuk periode bulan berjalan (WIB).
 * Tetap idempotent per `periodKey` agar tidak pernah tercatat ganda dalam 1 bulan.
 */
export async function executeAutoTransferNow(
  userId: string,
  scheduleId: number
): Promise<ExecutedAutoTransferInfo | null> {
  const schedule = await db.schedule.findFirst({
    where: { id: scheduleId, userId },
  });
  if (!schedule) return null;

  const { periodKey, year, month, day } = getCurrentWibPeriod();
  if (!schedule.lastRunPeriod && schedule.lastRun && toWibPeriodKey(schedule.lastRun) === periodKey) {
    return null;
  }

  return runScheduleAtomic(schedule, periodKey, year, month, day, false);
}
