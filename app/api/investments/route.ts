import { NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import {
    calculateMaturityDate,
    formatDepositDescription,
    normalizeDateUtc,
    normalizeTenorFromText,
} from "@/lib/deposit";
import {
  computeCappedDeduction,
  normalizeDepositTransactionDescriptions,
  settleMaturedDeposits,
} from "@/lib/deposit-settlement";
import { notifyWhatsappDepositSettled } from "@/lib/fonnte";

const investmentSchema = z.object({
  name: z.string().trim().optional().nullable(),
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
  await normalizeDepositTransactionDescriptions(user.id);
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
    const explicitName = raw.name?.trim() || "";
    if (!isDeposit && !explicitName) {
      return NextResponse.json({ error: "Nama investasi wajib diisi" }, { status: 400 });
    }
    const existingDepositCount = isDeposit
      ? await db.investment.count({
          where: { userId: user.id, type: "Deposito", platform: raw.platform },
        })
      : 0;
    const depositName = explicitName || (existingDepositCount > 0
      ? `${raw.platform} ${existingDepositCount + 1}`
      : raw.platform);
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
      const existingDeposits = isDeposit
        ? await tx.investment.findMany({
            where: { userId: user.id, type: "Deposito", platform: raw.platform },
            select: {
              name: true,
              transactionId: true,
              payoutTransactionId: true,
              interestTransactionId: true,
            },
          })
        : [];
      const includeName = existingDeposits.length > 0;

      if (includeName) {
        for (const existingDeposit of existingDeposits) {
          if (existingDeposit.transactionId) {
            await tx.transaction.updateMany({
              where: { id: existingDeposit.transactionId, userId: user.id },
              data: {
                description: formatDepositDescription(
                  "Deposito",
                  existingDeposit.name,
                  raw.platform,
                  true
                ),
              },
            });
          }
          if (existingDeposit.payoutTransactionId) {
            await tx.transaction.updateMany({
              where: { id: existingDeposit.payoutTransactionId, userId: user.id },
              data: {
                description: formatDepositDescription(
                  "Pencairan Deposito",
                  existingDeposit.name,
                  raw.platform,
                  true
                ),
              },
            });
          }
          if (existingDeposit.interestTransactionId) {
            await tx.transaction.updateMany({
              where: { id: existingDeposit.interestTransactionId, userId: user.id },
              data: {
                description: formatDepositDescription(
                  "Bunga Deposito",
                  existingDeposit.name,
                  raw.platform,
                  true
                ),
              },
            });
          }
        }
      }

      if (shouldDeduct && fundingAccount) {
        const cap = await computeCappedDeduction(tx, user.id, fundingAccount, raw.amount);
        deductedAmount = cap.deductAmount;
        wasCapped = cap.wasCapped;

        if (cap.deductAmount > 0) {
          const createdTx = await tx.transaction.create({
            data: {
              userId: user.id,
              description: isDeposit
                ? `${formatDepositDescription("Deposito", depositName, raw.platform, includeName)}${cap.wasCapped ? " [Saldo habis]" : ""}`
                : `Investasi ${explicitName} (${raw.platform})${cap.wasCapped ? " [Saldo habis]" : ""}`,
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
          name: isDeposit ? depositName : explicitName,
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

    await normalizeDepositTransactionDescriptions(user.id);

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
