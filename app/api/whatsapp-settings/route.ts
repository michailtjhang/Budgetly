import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { isFonnteConfigured, normalizeIndoPhoneNumber } from "@/lib/fonnte";

const whatsappSettingSchema = z.object({
  phoneNumber: z.string().min(8, "Nomor WhatsApp minimal 8 karakter"),
  active: z.boolean().default(true),
  notifyOnMatured: z.boolean().default(true),
  notifyBeforeMatured: z.boolean().default(true),
  notifyAutoTransfer: z.boolean().default(true),
});

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const setting = await db.whatsappSetting.findUnique({
    where: { userId: user.id },
  });

  return NextResponse.json({
    setting,
    fonnteConfigured: isFonnteConfigured(),
    hasEnvFallback: Boolean(process.env.FONNTE_DEFAULT_TARGET?.trim()),
  });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const raw = whatsappSettingSchema.parse(await req.json());
    const normalizedPhone = normalizeIndoPhoneNumber(raw.phoneNumber);
    if (!normalizedPhone) {
      return NextResponse.json(
        { error: "Format nomor WhatsApp tidak valid. Gunakan format 08xxx atau 628xxx." },
        { status: 400 }
      );
    }

    const setting = await db.whatsappSetting.upsert({
      where: { userId: user.id },
      update: {
        phoneNumber: normalizedPhone,
        active: raw.active,
        notifyOnMatured: raw.notifyOnMatured,
        notifyBeforeMatured: raw.notifyBeforeMatured,
        notifyAutoTransfer: raw.notifyAutoTransfer,
      },
      create: {
        userId: user.id,
        phoneNumber: normalizedPhone,
        active: raw.active,
        notifyOnMatured: raw.notifyOnMatured,
        notifyBeforeMatured: raw.notifyBeforeMatured,
        notifyAutoTransfer: raw.notifyAutoTransfer,
      },
    });

    return NextResponse.json({
      setting,
      fonnteConfigured: isFonnteConfigured(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof z.ZodError ? error.issues[0]?.message || "Input tidak valid" : "Invalid request" },
      { status: 400 }
    );
  }
}

export { POST as PUT };

export async function DELETE() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await db.whatsappSetting.deleteMany({ where: { userId: user.id } });
  return NextResponse.json({ ok: true });
}
