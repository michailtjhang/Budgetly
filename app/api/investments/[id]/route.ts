import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { z } from "zod";
import {
  calculateDepositInterest,
  calculateMaturityDate,
  formatDepositDescription,
  getTodayWibUtc,
  normalizeDateUtc,
  normalizeTenorFromText,
} from "@/lib/deposit";
import {
  computeCappedDeduction,
  normalizeDepositTransactionDescriptions,
  settleMaturedDeposits,
} from "@/lib/deposit-settlement";

const updateInvestmentSchema = z.object({
  name: z.string().trim().optional().nullable(),
  platform: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  amount: z.number().positive().optional(),
  units: z.number().positive().optional().nullable(),
  note: z.string().optional().nullable(),
  startDate: z.string().optional().nullable(),
  tenor: z.string().optional().nullable(),
  interestRate: z.number().min(0).max(100).optional().nullable(),
  taxRate: z.number().min(0).max(100).optional().nullable(),
  fundingAccount: z.string().optional().nullable(),
  deductFromAccount: z.boolean().optional(),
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
    const nextPlatform = raw.platform ?? existing.platform;
    const nextType = raw.type ?? existing.type;
    const nextAmount = raw.amount ?? existing.amount;
    const isDeposit = nextType === "Deposito";
    const explicitName = raw.name?.trim() || "";
    if (!isDeposit && !explicitName && raw.name !== undefined) {
      return NextResponse.json({ error: "Nama investasi wajib diisi" }, { status: 400 });
    }
    const nextName = isDeposit
      ? (explicitName || nextPlatform)
      : (explicitName || existing.name);

    const nextStartDate = isDeposit
      ? (raw.startDate !== undefined ? (raw.startDate ? normalizeDateUtc(raw.startDate) : null) : existing.startDate)
      : null;
    const nextTenor = isDeposit
      ? (raw.tenor !== undefined ? normalizeTenorFromText(raw.tenor) : existing.tenor)
      : null;
    const nextMaturityDate = isDeposit && nextStartDate && nextTenor
      ? calculateMaturityDate(nextStartDate, nextTenor)
      : null;
    const nextInterestRate = isDeposit
      ? (raw.interestRate !== undefined ? (raw.interestRate === null ? null : Number(raw.interestRate)) : existing.interestRate)
      : null;
    const nextTaxRate = isDeposit
      ? (raw.taxRate !== undefined ? (raw.taxRate === null ? 20 : Number(raw.taxRate)) : (existing.taxRate ?? 20))
      : null;
    const includeDepositName = isDeposit
      ? (await db.investment.count({
          where: {
            userId: user.id,
            type: "Deposito",
            platform: nextPlatform,
            id: { not: id },
          },
        })) > 0
      : false;

    const shouldDeduct = raw.deductFromAccount !== undefined
      ? raw.deductFromAccount
      : Boolean(existing.transactionId || existing.fundingAccount);
    const nextFundingAccount = shouldDeduct
      ? ((raw.fundingAccount !== undefined ? raw.fundingAccount?.trim() : existing.fundingAccount) || nextPlatform)
      : null;

    const todayWibUtc = getTodayWibUtc();
    const isNowMatured = Boolean(isDeposit && nextMaturityDate && nextMaturityDate.getTime() <= todayWibUtc.getTime());

    let deductedAmount = 0;
    let wasCapped = false;

    const updated = await db.$transaction(async (tx) => {
      // 1) Kelola transaksi pemotongan saldo (di-cap agar saldo akun tidak minus!)
      let nextTransactionId = existing.transactionId;
      if (shouldDeduct && nextFundingAccount) {
        const cap = await computeCappedDeduction(
          tx,
          user.id,
          nextFundingAccount,
          nextAmount,
          existing.transactionId
        );
        deductedAmount = cap.deductAmount;
        wasCapped = cap.wasCapped;

        if (cap.deductAmount > 0) {
          const txData = {
            description: isDeposit
              ? `${formatDepositDescription("Deposito", nextName, nextPlatform, includeDepositName)}${cap.wasCapped ? " [Saldo habis]" : ""}`
              : `Investasi ${nextName} (${nextPlatform})${cap.wasCapped ? " [Saldo habis]" : ""}`,
            amount: cap.deductAmount,
            type: "expense",
            account: nextFundingAccount,
            category: "Investasi & Saham",
            date: nextStartDate || existing.createdAt,
          };

          if (existing.transactionId) {
            const foundTx = await tx.transaction.findFirst({
              where: { id: existing.transactionId, userId: user.id },
            });
            if (foundTx) {
              await tx.transaction.update({ where: { id: foundTx.id }, data: txData });
              nextTransactionId = foundTx.id;
            } else {
              const createdTx = await tx.transaction.create({ data: { ...txData, userId: user.id } });
              nextTransactionId = createdTx.id;
            }
          } else {
            const createdTx = await tx.transaction.create({ data: { ...txData, userId: user.id } });
            nextTransactionId = createdTx.id;
          }
        } else if (existing.transactionId) {
          await tx.transaction.deleteMany({
            where: { id: existing.transactionId, userId: user.id },
          });
          nextTransactionId = null;
        }
      } else if (existing.transactionId) {
        await tx.transaction.deleteMany({
          where: { id: existing.transactionId, userId: user.id },
        });
        nextTransactionId = null;
      }

      // 2) Kelola transaksi pencairan jika deposito sebelumnya sudah pernah cair
      let nextMaturedAt = existing.maturedAt;
      let nextPayoutTxId = existing.payoutTransactionId;
      let nextInterestTxId = existing.interestTransactionId;

      if (existing.maturedAt) {
        if (!isNowMatured) {
          // Tanggal jatuh tempo dimundurkan ke masa depan -> batalkan pencairan lama
          const idsToDelete = [existing.payoutTransactionId, existing.interestTransactionId].filter(
            (v): v is number => typeof v === "number"
          );
          if (idsToDelete.length > 0) {
            await tx.transaction.deleteMany({ where: { id: { in: idsToDelete }, userId: user.id } });
          }
          nextMaturedAt = null;
          nextPayoutTxId = null;
          nextInterestTxId = null;
        } else if (nextMaturityDate) {
          // Masih sudah jatuh tempo -> sinkronkan nominal & tanggal pencairan
          const payoutAccount = nextFundingAccount || nextPlatform;
          if (existing.payoutTransactionId) {
            await tx.transaction.updateMany({
              where: { id: existing.payoutTransactionId, userId: user.id },
              data: {
                description: formatDepositDescription(
                  "Pencairan Deposito",
                  nextName,
                  nextPlatform,
                  includeDepositName
                ),
                amount: nextAmount,
                account: payoutAccount,
                date: nextMaturityDate,
              },
            });
          }
          const interest = calculateDepositInterest({
            amount: nextAmount,
            interestRate: nextInterestRate,
            startDate: nextStartDate,
            maturityDate: nextMaturityDate,
            tenor: nextTenor,
            taxRate: nextTaxRate,
          });
          const netInterest = interest ? interest.netInterest : 0;
          if (netInterest > 0) {
            if (existing.interestTransactionId) {
              await tx.transaction.updateMany({
                where: { id: existing.interestTransactionId, userId: user.id },
                data: {
                  description: formatDepositDescription(
                    "Bunga Deposito",
                    nextName,
                    nextPlatform,
                    includeDepositName
                  ),
                  amount: netInterest,
                  account: payoutAccount,
                  date: nextMaturityDate,
                },
              });
            } else {
              const iTx = await tx.transaction.create({
                data: {
                  userId: user.id,
                  description: formatDepositDescription(
                    "Bunga Deposito",
                    nextName,
                    nextPlatform,
                    includeDepositName
                  ),
                  amount: netInterest,
                  type: "income",
                  account: payoutAccount,
                  category: "Bunga",
                  date: nextMaturityDate,
                },
              });
              nextInterestTxId = iTx.id;
            }
          } else if (existing.interestTransactionId) {
            await tx.transaction.deleteMany({
              where: { id: existing.interestTransactionId, userId: user.id },
            });
            nextInterestTxId = null;
          }
        }
      }

      return tx.investment.update({
        where: { id },
        data: {
          name: nextName,
          platform: nextPlatform,
          type: nextType,
          amount: nextAmount,
          ...(raw.units !== undefined ? { units: raw.units ?? null } : {}),
          ...(raw.note !== undefined ? { note: raw.note ?? null } : {}),
          startDate: nextStartDate,
          tenor: nextTenor,
          maturityDate: nextMaturityDate,
          interestRate: nextInterestRate,
          taxRate: nextTaxRate,
          fundingAccount: nextFundingAccount,
          transactionId: nextTransactionId,
          maturedAt: nextMaturedAt,
          payoutTransactionId: nextPayoutTxId,
          interestTransactionId: nextInterestTxId,
        },
      });
    });

    await normalizeDepositTransactionDescriptions(user.id);

    // Jika baru menjadi jatuh tempo setelah diedit, cairkan sekarang juga
    const settledNow = isNowMatured && !updated.maturedAt ? await settleMaturedDeposits(user.id) : [];
    const finalRecord = settledNow.some((s) => s.investmentId === updated.id)
      ? await db.investment.findUnique({ where: { id: updated.id } })
      : updated;

    return NextResponse.json({
      ...(finalRecord || updated),
      _meta: {
        deductedAmount,
        wasCapped,
        autoSettled: settledNow.some((s) => s.investmentId === updated.id),
      },
    });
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

  await db.$transaction(async (tx) => {
    const txIds = [item.transactionId, item.payoutTransactionId, item.interestTransactionId].filter(
      (v): v is number => typeof v === "number"
    );
    if (txIds.length > 0) {
      await tx.transaction.deleteMany({ where: { id: { in: txIds }, userId: user.id } });
    }
    await tx.investment.delete({ where: { id } });
  });

  return NextResponse.json({ ok: true, deletedTransactionId: item.transactionId });
}
