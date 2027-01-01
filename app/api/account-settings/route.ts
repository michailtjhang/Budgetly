import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import { getCurrentWibPeriod, getWibDateKeyOffset, getYesterdayWibKey } from "@/lib/account-presets";
import { applyAccountRules, applyDailyAccountInterest } from "@/lib/account-rules";

const accountSettingSchema = z.object({
  accountName: z.string().min(1),
  kind: z.enum(["digital", "bank"]),
  interestRate: z.number().min(0).max(100).default(0),
  taxRate: z.number().min(0).max(100).default(20),
  adminFee: z.number().min(0).default(0),
  interestFrequency: z.enum(["daily", "monthly"]).default("monthly"),
  billingDay: z.number().int().min(1).max(31).default(1),
  active: z.boolean().default(true),
  note: z.string().optional().nullable(),
  applyThisMonth: z.boolean().optional(),
});

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Jalankan aturan bulanan yang sudah jatuh tanggalnya saat user membuka dashboard
  const applied = await applyAccountRules(user.id);
  const settings = await db.accountSetting.findMany({
    where: { userId: user.id },
    orderBy: [{ kind: "asc" }, { accountName: "asc" }],
  });

  return NextResponse.json({
    settings,
    appliedCount: applied.length,
    periodKey: getCurrentWibPeriod().periodKey,
  });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const raw = accountSettingSchema.parse(await req.json());
    const { periodKey, day } = getCurrentWibPeriod();
    const isDueAlready = day >= raw.billingDay;

    // Jika tanggal sudah lewat bulan ini:
    // - applyThisMonth === true  -> lastRunPeriod = null lalu jalankan sekarang
    // - applyThisMonth !== true  -> set lastRunPeriod = periodKey agar mulai bulan depan (hindari dobel potong)
    const shouldMarkRan = raw.active && isDueAlready && raw.applyThisMonth === false;

    const accountName = raw.accountName.trim();
    const existing = await db.accountSetting.findUnique({
      where: { userId_accountName: { userId: user.id, accountName } },
    });
    const frequency = raw.kind === "digital" ? raw.interestFrequency : "monthly";
    const runDailyNow = frequency === "daily" && raw.active && raw.applyThisMonth === true;
    // Mulai mode harian: baseline = kemarin (tanpa backfill), hari ini diproses besok.
    // Jika user centang jalankan 1 hari sekarang, set baseline = 2 hari lalu agar 1 hari (kemarin) langsung dikreditkan.
    const needsDailyBaseline =
      runDailyNow ||
      (frequency === "daily" &&
        (existing?.interestFrequency !== "daily" || !existing?.lastInterestDate));
    const baselineKey = runDailyNow ? getWibDateKeyOffset(-2) : getYesterdayWibKey();

    const saved = await db.accountSetting.upsert({
      where: {
        userId_accountName: {
          userId: user.id,
          accountName: raw.accountName.trim(),
        },
      },
      update: {
        kind: raw.kind,
        interestRate: raw.kind === "digital" ? raw.interestRate : 0,
        taxRate: raw.kind === "digital" ? raw.taxRate : 0,
        adminFee: raw.adminFee,
        billingDay: raw.billingDay,
        active: raw.active,
        interestFrequency: frequency,
        ...(needsDailyBaseline ? { lastInterestDate: baselineKey } : {}),
        note: raw.note ?? null,
        ...(raw.applyThisMonth === true ? { lastRunPeriod: null } : {}),
        ...(shouldMarkRan ? { lastRunPeriod: periodKey } : {}),
      },
      create: {
        userId: user.id,
        accountName: raw.accountName.trim(),
        kind: raw.kind,
        interestRate: raw.kind === "digital" ? raw.interestRate : 0,
        taxRate: raw.kind === "digital" ? raw.taxRate : 0,
        adminFee: raw.adminFee,
        billingDay: raw.billingDay,
        active: raw.active,
        interestFrequency: frequency,
        lastInterestDate: frequency === "daily" ? baselineKey : null,
        note: raw.note ?? null,
        lastRunPeriod: shouldMarkRan ? periodKey : null,
      },
    });

    const appliedThisMonth: Array<{ settingId: number; interestAdded: number; adminDeducted: number }> = [];

    if (runDailyNow) {
      const dailyResults = await applyDailyAccountInterest(user.id);
      const monthlyResults =
        raw.adminFee > 0 && isDueAlready ? await applyAccountRules(user.id) : [];

      const myDaily = dailyResults.find((d) => d.settingId === saved.id);
      const myMonthly = monthlyResults.find((m) => m.settingId === saved.id);
      if (myDaily || myMonthly) {
        appliedThisMonth.push({
          settingId: saved.id,
          interestAdded: (myDaily?.totalInterestAdded || 0) + (myMonthly?.interestAdded || 0),
          adminDeducted: myMonthly?.adminDeducted || 0,
        });
      }
    } else if (raw.active && raw.applyThisMonth === true) {
      const applied = await applyAccountRules(user.id);
      for (const a of applied) {
        if (a.settingId === saved.id) {
          appliedThisMonth.push({
            settingId: a.settingId,
            interestAdded: a.interestAdded,
            adminDeducted: a.adminDeducted,
          });
        }
      }
    }

    const finalSetting = appliedThisMonth.length > 0
      ? await db.accountSetting.findUnique({ where: { id: saved.id } })
      : saved;

    return NextResponse.json({
      setting: finalSetting || saved,
      appliedThisMonth,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof z.ZodError ? error.issues : "Invalid request" },
      { status: 400 }
    );
  }
}
