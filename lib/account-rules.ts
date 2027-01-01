import { db } from "@/lib/db";
import { calculateMonthlyAccountInterest, getCurrentWibPeriod, getYesterdayWibKey } from "@/lib/account-presets";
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

const DAY_MS = 86400_000;
const MAX_CATCHUP_DAYS = 60;

function dateKeyToUtcMs(key: string): number {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
}

export interface AppliedDailyInterestResult {
    settingId: number;
    userId: string;
    accountName: string;
    daysCredited: number;
    totalInterestAdded: number;
    interestRate: number;
    taxRate: number;
    lastDateKey: string;
}

/**
 * Bunga HARIAN bank digital: kredit 1 transaksi bunga per hari (saldo akhir hari × bunga/365 − pajak).
 * Hanya hari yang sudah lewat (sampai kemarin WIB) yang diproses; jika app tidak dibuka beberapa hari,
 * hari-hari yang terlewat dikejar otomatis (maks 60 hari). Aman dipanggil berulang (atomic claim `lastInterestDate`).
 */
export async function applyDailyAccountInterest(userId?: string): Promise<AppliedDailyInterestResult[]> {
    const yesterdayKey = getYesterdayWibKey();
    const rules = await db.accountSetting.findMany({
        where: {
            ...(userId ? { userId } : {}),
            active: true,
            interestFrequency: "daily",
            interestRate: { gt: 0 },
            OR: [{ lastInterestDate: null }, { lastInterestDate: { lt: yesterdayKey } }],
        },
    });

    const results: AppliedDailyInterestResult[] = [];

    for (const rule of rules) {
        try {
            const prevKey = rule.lastInterestDate;
            if (!prevKey) {
                // Data lama tanpa baseline: mulai dari hari ini, tanpa backfill
                await db.accountSetting.updateMany({
                    where: { id: rule.id, lastInterestDate: null },
                    data: { lastInterestDate: yesterdayKey },
                });
                continue;
            }

            const endMs = dateKeyToUtcMs(yesterdayKey);
            let startMs = dateKeyToUtcMs(prevKey) + DAY_MS;
            if (endMs - startMs > (MAX_CATCHUP_DAYS - 1) * DAY_MS) {
                startMs = endMs - (MAX_CATCHUP_DAYS - 1) * DAY_MS;
            }

            const outcome = await db.$transaction(
                async (tx) => {
                    const claim = await tx.accountSetting.updateMany({
                        where: { id: rule.id, active: true, lastInterestDate: prevKey },
                        data: { lastInterestDate: yesterdayKey },
                    });
                    if (claim.count === 0) return { days: 0, total: 0 };

                    const txs = await tx.transaction.findMany({
                        where: { userId: rule.userId, account: rule.accountName },
                        select: { type: true, amount: true, date: true },
                    });

                    let extra = 0;
                    let n = 0;
                    for (let t = startMs; t <= endMs; t += DAY_MS) {
                        const endOfDay = t + DAY_MS - 1;
                        const balance =
                            txs.reduce((s, x) => {
                                if (x.date.getTime() > endOfDay) return s;
                                const amt = Number(x.amount) || 0;
                                return x.type === "income" ? s + amt : s - amt;
                            }, 0) + extra;
                        if (balance <= 0) continue;

                        const calc = calculateMonthlyAccountInterest({
                            balance,
                            interestRate: rule.interestRate,
                            taxRate: rule.taxRate,
                            daysInPeriod: 1,
                        });
                        if (calc.netInterest <= 0) continue;

                        const dayKey = new Date(t).toISOString().slice(0, 10);
                        await tx.transaction.create({
                            data: {
                                userId: rule.userId,
                                description: `Bunga Harian ${rule.accountName} (${rule.interestRate}% p.a. • ${dayKey})`,
                                amount: calc.netInterest,
                                type: "income",
                                account: rule.accountName,
                                category: "Bunga",
                                date: new Date(t),
                            },
                        });
                        extra += calc.netInterest;
                        n++;
                    }
                    return { days: n, total: extra };
                },
                { timeout: 20000 }
            );
            if (outcome.days > 0 && outcome.total > 0) {
                results.push({
                    settingId: rule.id,
                    userId: rule.userId,
                    accountName: rule.accountName,
                    daysCredited: outcome.days,
                    totalInterestAdded: outcome.total,
                    interestRate: rule.interestRate,
                    taxRate: rule.taxRate,
                    lastDateKey: yesterdayKey,
                });
            }
        } catch (err) {
            console.error(`[AccountRules] Gagal bunga harian #${rule.id} (${rule.accountName}):`, err);
        }
    }

    return results;
}

/**
 * Menjalankan aturan bunga tabungan & biaya admin bulanan untuk semua akun aktif
 * yang sudah melewati `billingDay` pada bulan berjalan (WIB) dan belum dieksekusi di periode ini.
 * Aman dipanggil berkali-kali (idempotent via atomic claim pada `lastRunPeriod`).
 */
export async function applyAccountRules(userId?: string): Promise<AppliedAccountRuleResult[]> {
    await applyDailyAccountInterest(userId);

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

        const isDaily = rule.interestFrequency === "daily";
        if (isDaily ? rule.adminFee <= 0 : rule.interestRate <= 0 && rule.adminFee <= 0) continue;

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
                if (!isDaily && rule.interestRate > 0 && currentBalance > 0) {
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
