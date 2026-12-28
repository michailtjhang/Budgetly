import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import { calculateMaturityDate, normalizeDateUtc, normalizeTenorFromText } from "@/lib/deposit";
import { computeCappedDeduction, settleMaturedDeposits } from "@/lib/deposit-settlement";
import { notifyWhatsappDepositSettled } from "@/lib/fonnte";

const investmentSchema = z.object({
  name: z.string().min(1),
  platform: z.string().min(1),
  type: z.string().min(1),
  amount: z.number().positive(),
  units: z.number().positive().optional().nullable(),
  note: z.string().optional().nullable(),
  startDate: z.string().optional().nullable(),
  tenor: z.string().optional().nullable(),
  interestRate: z.number().min(0).max(100).optional().nullable(),
  taxRate: z.number().min(0).max(100).optional().nullable(),
  fundingAccount: z.string().optional().nullable(),
  deductFromAccount: z.boolean().optional(),
});

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Otomatis cairkan deposito yang sudah jatuh tempo / lewat waktu
  const settled = await settleMaturedDeposits(user.id);
  if (settled.length > 0) {
    await notifyWhatsappDepositSettled(settled).catch((err) =>
      console.error("[Investments GET] WA notify error:", err)
    );
  }
  return NextResponse.json(await db.investment.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }));
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const raw = investmentSchema.parse(await req.json());
    const isDeposit = raw.type === "Deposito";
    const startDate = isDeposit && raw.startDate ? normalizeDateUtc(raw.startDate) : null;
    const tenor = isDeposit ? normalizeTenorFromText(raw.tenor) : null;
    const maturityDate = isDeposit && startDate && tenor ? calculateMaturityDate(startDate, tenor) : null;
    const interestRate = isDeposit && raw.interestRate !== undefined && raw.interestRate !== null
      ? Number(raw.interestRate)
      : null;
    const taxRate = isDeposit
      ? (raw.taxRate !== undefined && raw.taxRate !== null ? Number(raw.taxRate) : 20)
      : null;

    // Default untuk Deposito: potong saldo dari akun bank digital, di-cap maksimal sebesar saldo tersedia (minimal Rp 0)
    const shouldDeduct = isDeposit ? raw.deductFromAccount !== false : Boolean(raw.deductFromAccount && raw.fundingAccount);
    const fundingAccount = shouldDeduct
      ? (raw.fundingAccount?.trim() || raw.platform)
      : null;

    let deductedAmount = 0;
    let wasCapped = false;

    const created = await db.$transaction(async (tx) => {
      let transactionId: number | null = null;

      if (shouldDeduct && fundingAccount) {
        const cap = await computeCappedDeduction(tx, user.id, fundingAccount, raw.amount);
        deductedAmount = cap.deductAmount;
        wasCapped = cap.wasCapped;

        if (cap.deductAmount > 0) {
          const createdTx = await tx.transaction.create({
            data: {
              userId: user.id,
              description: `${isDeposit ? "Deposito" : "Investasi"} ${raw.name.trim()} (${raw.platform})${cap.wasCapped ? " [Saldo habis]" : ""}`,
              amount: cap.deductAmount,
              type: "expense",
              account: fundingAccount,
              category: "Investasi & Saham",
              date: startDate || new Date(),
            },
          });
          transactionId = createdTx.id;
        }
      }

      return tx.investment.create({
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
          interestRate,
          taxRate,
          fundingAccount,
          transactionId,
        },
      });
    });

    // Jika deposito yang baru diinput ternyata sudah lewat tanggal jatuh tempo, otomatis cairkan kembali ke akun
    const settledNow = isDeposit && maturityDate ? await settleMaturedDeposits(user.id) : [];
    const finalRecord = settledNow.some((s) => s.investmentId === created.id)
      ? await db.investment.findUnique({ where: { id: created.id } })
      : created;

    return NextResponse.json({
      ...(finalRecord || created),
      _meta: {
        deductedAmount,
        wasCapped,
        autoSettled: settledNow.some((s) => s.investmentId === created.id),
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof z.ZodError ? error.issues : "Invalid request" }, { status: 400 });
  }
}
