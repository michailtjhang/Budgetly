import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { calculateDepositInterest, formatDepositDescription, getTodayWibUtc } from "@/lib/deposit";

type DbClient = Prisma.TransactionClient | typeof db;

export async function normalizeDepositTransactionDescriptions(userId: string): Promise<void> {
    const deposits = await db.investment.findMany({
        where: { userId, type: "Deposito" },
        select: {
            name: true,
            platform: true,
            transactionId: true,
            payoutTransactionId: true,
            interestTransactionId: true,
        },
    });
    const countByPlatform = deposits.reduce((counts, deposit) => {
        counts.set(deposit.platform, (counts.get(deposit.platform) || 0) + 1);
        return counts;
    }, new Map<string, number>());

    for (const deposit of deposits) {
        const includeName = (countByPlatform.get(deposit.platform) || 0) > 1;
        const linkedTransactions = [
            { id: deposit.transactionId, kind: "Deposito" as const },
            { id: deposit.payoutTransactionId, kind: "Pencairan Deposito" as const },
            { id: deposit.interestTransactionId, kind: "Bunga Deposito" as const },
        ];

        for (const linkedTransaction of linkedTransactions) {
            if (!linkedTransaction.id) continue;
            await db.transaction.updateMany({
                where: { id: linkedTransaction.id, userId },
                data: {
                    description: formatDepositDescription(
                        linkedTransaction.kind,
                        deposit.name,
                        deposit.platform,
                        includeName
                    ),
                },
            });
        }
    }
}

/**
 * Hitung saldo aktual sebuah akun milik user (opsional mengecualikan 1 ID transaksi).
 */
export async function computeAccountBalance(
    client: DbClient,
    userId: string,
    account: string,
    excludeTransactionId?: number | null
): Promise<number> {
    const txs = await client.transaction.findMany({
        where: {
            userId,
            account,
            ...(excludeTransactionId ? { id: { not: excludeTransactionId } } : {}),
        },
        select: { type: true, amount: true },
    });

    return txs.reduce((sum, t) => {
        const amt = Number(t.amount) || 0;
        return t.type === "income" ? sum + amt : sum - amt;
    }, 0);
}

/**
 * Hitung nominal yang dipotong dari akun agar saldo tidak pernah menjadi minus.
 * Misal saldo 1.000.000 dan deposit 1.031.830 -> yang dipotong 1.000.000 (saldo jadi 0).
 */
export async function computeCappedDeduction(
    client: DbClient,
    userId: string,
    account: string,
    requestedAmount: number,
    excludeTransactionId?: number | null
): Promise<{ deductAmount: number; availableBalance: number; wasCapped: boolean }> {
    const availableBalance = await computeAccountBalance(client, userId, account, excludeTransactionId);
    const positiveAvailable = Math.max(0, availableBalance);
    const deductAmount = Math.min(requestedAmount, positiveAvailable);
    return {
        deductAmount,
        availableBalance,
        wasCapped: deductAmount < requestedAmount,
    };
}

export interface SettledDepositInfo {
    investmentId: number;
    userId: string;
    name: string;
    platform: string;
    payoutAccount: string;
    principalAmount: number;
    netInterest: number;
    totalPayout: number;
    maturityDate: Date;
    interestRate: number | null;
    taxRate: number | null;
    tenor: string | null;
    startDate: Date | null;
}

/**
 * Otomatis mencairkan deposito yang sudah mencapai / melewati tanggal jatuh tempo (WIB).
 * Idempotent & aman dari double payout menggunakan atomic claim pada `maturedAt: null`.
 */
export async function settleMaturedDeposits(userId?: string): Promise<SettledDepositInfo[]> {
    const todayWibUtc = getTodayWibUtc();
    // Semua deposito dengan maturityDate <= hari ini (WIB) dianggap siap cair
    const endOfTodayUtc = new Date(todayWibUtc.getTime() + 86400_000);

    const candidates = await db.investment.findMany({
        where: {
            ...(userId ? { userId } : {}),
            type: "Deposito",
            maturedAt: null,
            maturityDate: { not: null, lt: endOfTodayUtc },
        },
        orderBy: { maturityDate: "asc" },
    });

    const depositCounts = await db.investment.groupBy({
        by: ["platform"],
        where: {
            ...(userId ? { userId } : {}),
            type: "Deposito",
        },
        _count: { _all: true },
    });
    const depositCountByPlatform = new Map(
        depositCounts.map((item) => [item.platform, item._count._all])
    );

    const settled: SettledDepositInfo[] = [];

    for (const dep of candidates) {
        if (!dep.maturityDate) continue;
        const payoutAccount = (dep.fundingAccount || dep.platform || "Lainnya").trim();
        const includeName = (depositCountByPlatform.get(dep.platform) || 0) > 1;
        const interest = calculateDepositInterest({
            amount: dep.amount,
            interestRate: dep.interestRate,
            startDate: dep.startDate,
            maturityDate: dep.maturityDate,
            tenor: dep.tenor,
            taxRate: dep.taxRate,
        });
        const netInterest = interest ? interest.netInterest : 0;

        try {
            const didSettle = await db.$transaction(async (tx) => {
                // Atomic claim supaya tidak pernah cair 2x walau dipanggil bersamaan
                const claim = await tx.investment.updateMany({
                    where: { id: dep.id, maturedAt: null },
                    data: { maturedAt: new Date() },
                });
                if (claim.count === 0) return false;

                // 1. Masukkan kembali pokok deposito ke akun
                const principalTx = await tx.transaction.create({
                    data: {
                        userId: dep.userId,
                        description: formatDepositDescription(
                            "Pencairan Deposito",
                            dep.name,
                            dep.platform,
                            includeName
                        ),
                        amount: dep.amount,
                        type: "income",
                        account: payoutAccount,
                        category: "Investasi & Saham",
                        date: dep.maturityDate!,
                    },
                });

                // 2. Masukkan bunga bersih (jika ada) sebagai kategori "Bunga"
                let interestTxId: number | null = null;
                if (netInterest > 0) {
                    const interestTx = await tx.transaction.create({
                        data: {
                            userId: dep.userId,
                            description: formatDepositDescription(
                                "Bunga Deposito",
                                dep.name,
                                dep.platform,
                                includeName
                            ),
                            amount: netInterest,
                            type: "income",
                            account: payoutAccount,
                            category: "Bunga",
                            date: dep.maturityDate!,
                        },
                    });
                    interestTxId = interestTx.id;
                }

                await tx.investment.update({
                    where: { id: dep.id },
                    data: {
                        payoutTransactionId: principalTx.id,
                        interestTransactionId: interestTxId,
                    },
                });

                return true;
            });

            if (didSettle) {
                settled.push({
                    investmentId: dep.id,
                    userId: dep.userId,
                    name: dep.name,
                    platform: dep.platform,
                    payoutAccount,
                    principalAmount: dep.amount,
                    netInterest,
                    totalPayout: dep.amount + netInterest,
                    maturityDate: dep.maturityDate,
                    interestRate: dep.interestRate,
                    taxRate: dep.taxRate,
                    tenor: dep.tenor,
                    startDate: dep.startDate,
                });
            }
        } catch (err) {
            console.error(`[Deposit Settlement] Gagal mencairkan deposito #${dep.id}:`, err);
        }
    }

    return settled;
}
