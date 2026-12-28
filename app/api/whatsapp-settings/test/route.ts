import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import {
  isFonnteConfigured,
  normalizeIndoPhoneNumber,
  sendFonnteMessage,
} from "@/lib/fonnte";

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!isFonnteConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "FONNTE_TOKEN belum dikonfigurasi di .env atau Environment Variables Vercel.",
      },
      { status: 400 }
    );
  }

  let inputPhone: string | undefined;
  try {
    const text = await req.text();
    if (text.trim()) {
      const parsed = JSON.parse(text) as { phoneNumber?: string };
      if (typeof parsed.phoneNumber === "string") {
        inputPhone = parsed.phoneNumber;
      }
    }
  } catch {
    // Abaikan body kosong / tidak valid dan fallback ke nomor tersimpan
  }

  if (!inputPhone?.trim()) {
    const saved = await db.whatsappSetting.findUnique({ where: { userId: user.id } });
    inputPhone = saved?.phoneNumber;
  }

  if (!inputPhone?.trim()) {
    return NextResponse.json(
      { ok: false, error: "Masukkan nomor WhatsApp terlebih dahulu." },
      { status: 400 }
    );
  }

  const normalizedPhone = normalizeIndoPhoneNumber(inputPhone);
  if (!normalizedPhone) {
    return NextResponse.json(
      {
        ok: false,
        error: "Format nomor WhatsApp tidak valid. Gunakan format 08xxx atau 628xxx.",
      },
      { status: 400 }
    );
  }

  const message =
    `✅ *Tes Notifikasi WhatsApp Budgetly*\n\n` +
    `Koneksi ke *Fonnte* berhasil! 🎉\n` +
    `Notifikasi pencairan & pengingat jatuh tempo deposito akan dikirim ke nomor ini.\n\n` +
    `_Budgetly — Pengingat Deposito Otomatis_`;

  const res = await sendFonnteMessage({ target: normalizedPhone, message });
  if (!res.ok) {
    return NextResponse.json(
      { ok: false, error: res.reason || "Gagal mengirim pesan via Fonnte." },
      { status: 502 }
    );
  }

  return NextResponse.json({
    ok: true,
    message: "Pesan tes berhasil dikirim ke WhatsApp!",
  });
}
