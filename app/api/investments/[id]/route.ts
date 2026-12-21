import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import { calculateMaturityDate, normalizeDateUtc, normalizeTenorFromText } from "@/lib/deposit";

const updateInvestmentSchema = z.object({
  name: z.string().min(1).optional(),
  platform: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  amount: z.number().positive().optional(),
  units: z.number().positive().optional().nullable(),
  note: z.string().optional().nullable(),
  startDate: z.string().optional().nullable(),
  tenor: z.string().optional().nullable(),
});

async function resolveId(req: NextRequest, context: { params: Promise<{ id: string }> }): Promise<number> {
  const { id } = await context.params;
  const fromParam = Number(id);
  if (Number.isInteger(fromParam) && fromParam > 0) return fromParam;
  const fromQuery = Number(new URL(req.url).searchParams.get("id"));
  return Number.isInteger(fromQuery) && fromQuery > 0 ? fromQuery : 0;
}

export async function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const id = await resolveId(req, context);
  if (!id) return NextResponse.json({ error: "ID required" }, { status: 400 });

  const existing = await db.investment.findUnique({ where: { id } });
  if (!existing || existing.userId !== user.id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const raw = updateInvestmentSchema.parse(await req.json());
    const nextType = raw.type ?? existing.type;
    const nextStartDate = raw.startDate !== undefined
      ? (raw.startDate ? normalizeDateUtc(raw.startDate) : null)
      : existing.startDate;
    const nextTenor = raw.tenor !== undefined
      ? normalizeTenorFromText(raw.tenor)
      : existing.tenor;
    const nextMaturityDate =
      nextType === "Deposito" && nextStartDate && nextTenor
        ? calculateMaturityDate(nextStartDate, nextTenor)
        : nextType === "Deposito"
          ? null
          : existing.maturityDate;

    const updated = await db.investment.update({
      where: { id },
      data: {
        ...(raw.name !== undefined ? { name: raw.name.trim() } : {}),
        ...(raw.platform !== undefined ? { platform: raw.platform } : {}),
        ...(raw.type !== undefined ? { type: raw.type } : {}),
        ...(raw.amount !== undefined ? { amount: raw.amount } : {}),
        ...(raw.units !== undefined ? { units: raw.units ?? null } : {}),
        ...(raw.note !== undefined ? { note: raw.note ?? null } : {}),
        startDate: nextStartDate,
        tenor: nextTenor,
        maturityDate: nextMaturityDate,
      },
    });
    return NextResponse.json(updated);
  } catch (error) {
    return NextResponse.json({ error: error instanceof z.ZodError ? error.issues : "Invalid request" }, { status: 400 });
  }
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return PUT(req, context);
}

export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = await resolveId(req, context);
  if (!id) return NextResponse.json({ error: "ID required" }, { status: 400 });
  const item = await db.investment.findUnique({ where: { id } });
  if (!item || item.userId !== user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await db.investment.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
