import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import { getCurrentWibPeriod } from "@/lib/account-presets";
import { applyAccountRules } from "@/lib/account-rules";

const accountSettingSchema = z.object({
  accountName: z.string().min(1),
  kind: z.enum(["digital", "bank"]),
  interestRate: z.number().min(0).max(100).default(0),
  taxRate: z.number().min(0).max(100).default(20),
  adminFee: z.number().min(0).default(0),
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
        note: raw.note ?? null,
        lastRunPeriod: shouldMarkRan ? periodKey : null,
      },
    });

    const applied = raw.active && raw.applyThisMonth === true
      ? await applyAccountRules(user.id)
      : [];
    const finalSetting = applied.some((a) => a.settingId === saved.id)
      ? await db.accountSetting.findUnique({ where: { id: saved.id } })
      : saved;

    return NextResponse.json({
      setting: finalSetting || saved,
      appliedThisMonth: applied.filter((a) => a.settingId === saved.id),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof z.ZodError ? error.issues : "Invalid request" },
      { status: 400 }
    );
  }
}
