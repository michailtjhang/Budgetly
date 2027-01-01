export type AccountKind = "digital" | "bank";

export interface AccountPreset {
    accountName: string;
    kind: AccountKind;
    interestRate: number; // % p.a.
    taxRate: number; // %
    adminFee: number; // Rp / bulan
    billingDay: number; // 1..31
    interestFrequency?: "daily" | "monthly";
    note: string;
}

/**
 * Referensi default bunga tabungan bank digital & biaya admin bank konvensional di Indonesia (2025-2026).
 * Angka dapat berubah sesuai kebijakan bank & jenis kartu; user bisa mengubahnya kapan saja per akun.
 */
export const ACCOUNT_PRESETS: AccountPreset[] = [
    // --- Bank Digital (bunga tabungan, tanpa biaya admin bulanan) ---
    {
        accountName: "SeaBank",
        kind: "digital",
        interestRate: 3.5,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        interestFrequency: "daily",
        note: "Cair setiap hari! Kisaran 2.5–3.5% p.a. (sesuaikan rate akunmu)",
    },
    {
        accountName: "Jago",
        kind: "digital",
        interestRate: 3.0,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        note: "Kantong Nabung ~3% p.a. (Kantong Terkunci bisa 5%+)",
    },
    {
        accountName: "Krom Bank",
        kind: "digital",
        interestRate: 6.0,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        note: "Tabungan fleksibel kompetitif ~6% p.a.",
    },
    {
        accountName: "Superbank",
        kind: "digital",
        interestRate: 5.0,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        note: "Tabungan reguler/Celengan ~5–6% p.a. (promo bisa lebih tinggi)",
    },
    {
        accountName: "Bank Saqu",
        kind: "digital",
        interestRate: 3.0,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        note: "Saku Utama ~3% p.a. (Saku Booster promo bisa lebih tinggi)",
    },
    {
        accountName: "blu by BCA",
        kind: "digital",
        interestRate: 2.75,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        note: "bluAccount/bluSaving kisaran 2.75–3% p.a.",
    },
    {
        accountName: "Neo Bank",
        kind: "digital",
        interestRate: 4.0,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        interestFrequency: "daily",
        note: "Neo NOW cair harian kisaran 4–5% p.a.",
    },
    {
        accountName: "Allo Bank",
        kind: "digital",
        interestRate: 4.0,
        taxRate: 20,
        adminFee: 0,
        billingDay: 1,
        note: "Allo Grow berjenjang sesuai saldo & program",
    },

    // --- Bank Konvensional (biaya admin bulanan, tanpa bunga signifikan) ---
    {
        accountName: "BRI",
        kind: "bank",
        interestRate: 0,
        taxRate: 0,
        adminFee: 11500,
        billingDay: 16,
        note: "Sesuai setelanmu (BritAma umum Rp12rb+kartu; Simpedes Rp5.5–8rb+kartu)",
    },
    {
        accountName: "BCA",
        kind: "bank",
        interestRate: 0,
        taxRate: 0,
        adminFee: 15000,
        billingDay: 28,
        note: "Tahapan Mastercard Blue Rp15rb (GPN Rp14rb, Gold Rp16–17rb, Xpresi Rp10rb)",
    },
    {
        accountName: "BNI",
        kind: "bank",
        interestRate: 0,
        taxRate: 0,
        adminFee: 11000,
        billingDay: 28,
        note: "BNI Taplus Rp11rb (Taplus Muda Rp5rb)",
    },
    {
        accountName: "Mandiri",
        kind: "bank",
        interestRate: 0,
        taxRate: 0,
        adminFee: 12500,
        billingDay: 28,
        note: "Tabungan Rupiah Rp12.500 (Mandiri NOW Rp5rb)",
    },
    {
        accountName: "BJB",
        kind: "bank",
        interestRate: 0,
        taxRate: 0,
        adminFee: 7000,
        billingDay: 28,
        note: "bjb Tandamata Rp7rb (belum termasuk biaya kartu ATM Rp10.5–21.5rb)",
    },
    {
        accountName: "Permata",
        kind: "bank",
        interestRate: 0,
        taxRate: 0,
        adminFee: 17500,
        billingDay: 28,
        note: "Permata ME Rp17.500 jika saldo rata-rata < Rp1jt (gratis jika ≥ Rp1jt)",
    },
];

export function getAccountPreset(accountName: string): AccountPreset | undefined {
    return ACCOUNT_PRESETS.find((p) => p.accountName.toLowerCase() === accountName.toLowerCase());
}

export function getCurrentWibPeriod(): {
    periodKey: string;
    year: number;
    month: number; // 1..12
    day: number; // 1..31
    daysInPrevMonth: number;
} {
    const nowWib = new Date(Date.now() + 7 * 3600_000);
    const year = nowWib.getUTCFullYear();
    const month = nowWib.getUTCMonth() + 1;
    const day = nowWib.getUTCDate();
    const daysInPrevMonth = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
    return {
        periodKey: `${year}-${String(month).padStart(2, "0")}`,
        year,
        month,
        day,
        daysInPrevMonth,
    };
}

export function toWibDateKey(d: Date): string {
    const w = new Date(d.getTime() + 7 * 3600_000);
    return `${w.getUTCFullYear()}-${String(w.getUTCMonth() + 1).padStart(2, "0")}-${String(w.getUTCDate()).padStart(2, "0")}`;
}

export function getWibDateKeyOffset(daysOffset: number): string {
    return toWibDateKey(new Date(Date.now() + daysOffset * 86400_000));
}

export function getYesterdayWibKey(): string {
    return getWibDateKeyOffset(-1);
}

export function calculateMonthlyAccountInterest(params: {
    balance: number;
    interestRate: number;
    taxRate: number;
    daysInPeriod?: number;
}): { grossInterest: number; taxAmount: number; netInterest: number; daysInPeriod: number } {
    const balance = Math.max(0, Number(params.balance) || 0);
    const rate = Math.max(0, Number(params.interestRate) || 0);
    const taxRate = Math.max(0, Math.min(100, Number(params.taxRate) || 0));
    const daysInPeriod = params.daysInPeriod || 30;

    if (balance <= 0 || rate <= 0) {
        return { grossInterest: 0, taxAmount: 0, netInterest: 0, daysInPeriod };
    }

    const grossInterest = Math.round(balance * (rate / 100) * (daysInPeriod / 365));
    const taxAmount = Math.round(grossInterest * (taxRate / 100));
    const netInterest = grossInterest - taxAmount;
    return { grossInterest, taxAmount, netInterest, daysInPeriod };
}
