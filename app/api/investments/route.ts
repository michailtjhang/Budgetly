import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import { calculateMaturityDate, normalizeDateUtc, normalizeTenorFromText } from "@/lib/deposit";

const investmentSchema = z.object({
  name: z.string().min(1),
  platform: z.string().min(1),
  type: z.string().min(1),
  amount: z.number().positive(),
  units: z.number().positive().optional().nullable(),
  note: z.string().optional().nullable(),
  startDate: z.string().optional().nullable(),
  tenor: z.string().optional().nullable(),
});

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await db.investment.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }));
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const raw = investmentSchema.parse(await req.json());
    const startDate = raw.startDate ? normalizeDateUtc(raw.startDate) : null;
    const tenor = normalizeTenorFromText(raw.tenor);
    const maturityDate = startDate && tenor ? calculateMaturityDate(startDate, tenor) : null;

    const created = await db.investment.create({
      data: {
        userId: user.id,
        name: raw.name.trim(),
        platform: raw.platform,
        type: raw.type,
        amount: raw.amount,
        units: raw.units ?? null,
        note: raw.note ?? null,
        startDate,
        tenor,
        maturityDate,
      },
    });
    return NextResponse.json(created);
  } catch (error) {
    return NextResponse.json({ error: error instanceof z.ZodError ? error.issues : "Invalid request" }, { status: 400 });
  }
}
