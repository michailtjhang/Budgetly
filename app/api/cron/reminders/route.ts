import { NextResponse } from "next/server";
import { sendNotification, setVapidDetails } from "web-push";
import { db } from "@/lib/db";
import { formatDateIndoShort, getTenorLabel, getTodayWibUtc } from "@/lib/deposit";

export const dynamic = "force-dynamic";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_TELEGRAM_ID = process.env.TELEGRAM_ALLOWED_USER_ID;
const DEFAULT_CLERK_USER_ID = process.env.TELEGRAM_DEFAULT_CLERK_USER_ID;

function formatRupiah(amount: number): string {
  return new Intl.NumberFormat("id-ID").format(amount);
}

async function sendTelegramAlert(chatId: string, htmlText: string): Promise<boolean> {
  if (!BOT_TOKEN || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: "HTML",
      }),
    });
    return res.ok;
  } catch (err) {
    console.error("[Cron] Telegram alert error:", err);
    return false;
  }
}

async function getTelegramIdsForUser(userId: string): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const rows = await db.telegramUser.findMany({ where: { clerkUserId: userId } });
    for (const r of rows) {
      if (r.telegramId) ids.add(r.telegramId);
    }
  } catch {
    // ignore if table not ready
  }
  if (ALLOWED_TELEGRAM_ID && DEFAULT_CLERK_USER_ID && userId === DEFAULT_CLERK_USER_ID) {
    ids.add(ALLOWED_TELEGRAM_ID.trim());
  }
  return Array.from(ids);
}

async function sendPushToUser(userId: string, payload: string, canPush: boolean): Promise<number> {
  if (!canPush) return 0;
  const subs = await db.pushSubscription.findMany({ where: { userId } });
  let count = 0;
  for (const sub of subs) {
    try {
      await sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload
      );
      count++;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await db.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
      }
    }
  }
  return count;
}

// Dipanggil harian oleh Vercel Cron (lihat vercel.json). Dilindungi CRON_SECRET.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const canPush = Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
  if (canPush) {
    setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:admin@budgetly.app",
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
      process.env.VAPID_PRIVATE_KEY!
    );
  }

  // Tanggal hari ini dalam WIB (UTC midnight)
  const todayWibUtc = getTodayWibUtc();
  const todayDay = todayWibUtc.getUTCDate();
  const tomorrowDay = new Date(todayWibUtc.getTime() + 86400_000).getUTCDate();

  // 1) Pengingat Jadwal Otomatis (H-0 & H-1)
  const schedules = await db.schedule.findMany({
    where: { active: true, dayOfMonth: { in: [todayDay, tomorrowDay] } },
  });

  let schedulePushSent = 0;
  let scheduleTeleSent = 0;
  for (const s of schedules) {
    const isToday = s.dayOfMonth === todayDay;
    const title = isToday ? "⏰ Jadwal hari ini" : "🔔 Pengingat besok";
    const body = `${s.name}: ${s.fromAccount} → ${s.toAccount} • Rp ${formatRupiah(s.amount)}`;

    schedulePushSent += await sendPushToUser(
      s.userId,
      JSON.stringify({
        title,
        body,
        url: "/dashboard",
        tag: `schedule-${s.id}-${s.dayOfMonth}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(s.userId);
    const teleText =
      `<b>${title}</b>\n\n` +
      `📌 <b>${s.name}</b>\n` +
      `🔄 ${s.fromAccount} → ${s.toAccount}\n` +
      `💰 <code>Rp ${formatRupiah(s.amount)}</code>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) scheduleTeleSent++;
    }
  }

  // 2) Pengingat Deposito Jatuh Tempo (H-3, H-1, dan H-0 WIB)
  const targetOffsets = [0, 1, 3];
  const dayStart = new Date(todayWibUtc.getTime());
  const dayEnd = new Date(todayWibUtc.getTime() + 4 * 86400_000); // eksklusif sampai akhir H+3

  const deposits = await db.investment.findMany({
    where: {
      type: "Deposito",
      maturityDate: { gte: dayStart, lt: dayEnd },
    },
  });

  let depositPushSent = 0;
  let depositTeleSent = 0;
  let depositMatched = 0;

  for (const d of deposits) {
    if (!d.maturityDate) continue;
    const maturityUtc = new Date(
      Date.UTC(
        d.maturityDate.getUTCFullYear(),
        d.maturityDate.getUTCMonth(),
        d.maturityDate.getUTCDate()
      )
    );
    const diffDays = Math.round((maturityUtc.getTime() - todayWibUtc.getTime()) / 86400_000);
    if (!targetOffsets.includes(diffDays)) continue;
    depositMatched++;

    const statusLabel =
      diffDays === 0
        ? "💰 Deposito cair hari ini!"
        : diffDays === 1
          ? "⏰ Deposito cair besok!"
          : `🔔 Deposito cair ${diffDays} hari lagi`;

    const tenorText = d.tenor ? getTenorLabel(d.tenor) : "-";
    const body = `${d.name} (${d.platform} • ${tenorText}) • Rp ${formatRupiah(d.amount)} • Cair ${formatDateIndoShort(d.maturityDate)}`;

    depositPushSent += await sendPushToUser(
      d.userId,
      JSON.stringify({
        title: statusLabel,
        body,
        url: "/dashboard",
        tag: `deposit-${d.id}-d${diffDays}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(d.userId);
    const teleText =
      `<b>${statusLabel}</b>\n\n` +
      `🏦 <b>Bank Digital:</b> ${d.platform}\n` +
      `📝 <b>Nama Deposito:</b> ${d.name}\n` +
      `⏳ <b>Tenor:</b> ${tenorText}\n` +
      `💰 <b>Nominal:</b> <code>Rp ${formatRupiah(d.amount)}</code>\n` +
      `📅 <b>Mulai:</b> ${d.startDate ? formatDateIndoShort(d.startDate) : "-"}\n` +
      `🎯 <b>Tanggal Cair:</b> <b>${formatDateIndoShort(d.maturityDate)}</b>\n\n` +
      `💡 <i>Cek aplikasi ${d.platform} jika ingin mencairkan atau mematikan perpanjangan otomatis (ARO).</i>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) depositTeleSent++;
    }
  }

  return NextResponse.json({
    schedules: schedules.length,
    schedulePushSent,
    scheduleTeleSent,
    deposits: depositMatched,
    depositPushSent,
    depositTeleSent,
    pushEnabled: canPush,
    telegramEnabled: Boolean(BOT_TOKEN),
  });
}
