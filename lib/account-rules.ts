import { db } from "@/lib/db";
import { calculateMonthlyAccountInterest, getCurrentWibPeriod } from "@/lib/account-presets";
import { computeAccountBalance } from "@/lib/deposit-settlement";

export interface AppliedAccountRuleResult {
    settingId: number;
    userId: string;
    accountName: string;
    kind: string;
    periodKey: string;
    billingDay: number;
    interestAdded: number;
    adminDeducted: number;
    interestRate: number;
    taxRate: number;
}

/**
 * Menjalankan aturan bunga tabungan & biaya admin bulanan untuk semua akun aktif
 * yang sudah melewati `billingDay` pada bulan berjalan (WIB) dan belum dieksekusi di periode ini.
 * Aman dipanggil berkali-kali (idempotent via atomic claim pada `lastRunPeriod`).
 */
export async function applyAccountRules(userId?: string): Promise<AppliedAccountRuleResult[]> {
    const { periodKey, year, month, day, daysInPrevMonth } = getCurrentWibPeriod();
    const lastDayOfCurrentMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

    const rules = await db.accountSetting.findMany({
        where: {
            ...(userId ? { userId } : {}),
            active: true,
            OR: [
                { lastRunPeriod: null },
                { lastRunPeriod: { not: periodKey } },
            ],
        },
    });

    const results: AppliedAccountRuleResult[] = [];

    for (const rule of rules) {
        const effectiveBillingDay = Math.min(Math.max(1, rule.billingDay), lastDayOfCurrentMonth);
        if (day < effectiveBillingDay) continue;

        if (rule.interestRate <= 0 && rule.adminFee <= 0) continue;

        const txDate = new Date(Date.UTC(year, month - 1, effectiveBillingDay));

        try {
            const outcome = await db.$transaction(async (tx) => {
                // Atomic claim agar tidak pernah dobel bunga / dobel admin dalam 1 bulan
                const claim = await tx.accountSetting.updateMany({
                    where: {
                        id: rule.id,
                        active: true,
                        OR: [
                            { lastRunPeriod: null },
                            { lastRunPeriod: { not: periodKey } },
                        ],
                    },
                    data: { lastRunPeriod: periodKey },
                });
                if (claim.count === 0) return null;

                const currentBalance = await computeAccountBalance(tx, rule.userId, rule.accountName);
                let interestAdded = 0;
                let adminDeducted = 0;

                // 1) Kredit bunga tabungan (untuk bank digital / akun berbunga)
                if (rule.interestRate > 0 && currentBalance > 0) {
                    const calc = calculateMonthlyAccountInterest({
                        balance: currentBalance,
                        interestRate: rule.interestRate,
                        taxRate: rule.taxRate,
                        daysInPeriod: daysInPrevMonth,
                    });
                    if (calc.netInterest > 0) {
                        await tx.transaction.create({
                            data: {
                                userId: rule.userId,
                                description: `Bunga Tabungan ${rule.accountName} (${rule.interestRate}% p.a. • ${periodKey})`,
                                amount: calc.netInterest,
                                type: "income",
                                account: rule.accountName,
                                category: "Bunga",
                                date: txDate,
                            },
                        });
                        interestAdded = calc.netInterest;
                    }
                }

                // 2) Potong biaya admin bulanan (di-cap agar saldo tidak minus)
                if (rule.adminFee > 0) {
                    const available = Math.max(0, currentBalance + interestAdded);
                    const feeToDeduct = Math.min(rule.adminFee, available);
                    if (feeToDeduct > 0) {
                        await tx.transaction.create({
                            data: {
                                userId: rule.userId,
                                description: `Biaya Admin Bulanan ${rule.accountName} (${periodKey})${feeToDeduct < rule.adminFee ? " [Saldo habis]" : ""}`,
                                amount: feeToDeduct,
                                type: "expense",
                                account: rule.accountName,
                                category: "Biaya Admin & Pajak",
                                date: txDate,
                            },
                        });
                        adminDeducted = feeToDeduct;
                    }
                }

                return { interestAdded, adminDeducted };
            });

            if (outcome && (outcome.interestAdded > 0 || outcome.adminDeducted > 0)) {
                results.push({
                    settingId: rule.id,
                    userId: rule.userId,
                    accountName: rule.accountName,
                    kind: rule.kind,
                    periodKey,
                    billingDay: effectiveBillingDay,
                    interestAdded: outcome.interestAdded,
                    adminDeducted: outcome.adminDeducted,
                    interestRate: rule.interestRate,
                    taxRate: rule.taxRate,
                });
            }
        } catch (err) {
            console.error(`[AccountRules] Gagal proses aturan #${rule.id} (${rule.accountName}):`, err);
        }
    }

    return results;
}
