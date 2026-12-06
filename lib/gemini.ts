import { GoogleGenerativeAI } from "@google/generative-ai";
import { GoogleGenAI } from "@google/genai";
import type { Interactions } from "@google/genai";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
export const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
export const genAIv2 = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

// Bisa di-override lewat env GEMINI_MODELS="modelA,modelB" tanpa ubah kode
const MODELS = (process.env.GEMINI_MODELS || "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash,gemini-4-hydrogen")
    .split(",")
    .map((m) => m.trim().replace(/^models\//, ""))
    .filter(Boolean);
const HYDROGEN_TIMEOUT_MS = 10000;
const FLASH_TIMEOUT_MS = 15000;
const TOTAL_BUDGET_MS = 40000; // harus < maxDuration webhook (60s)

// Model yang sudah terbukti gagal (404/403) di instance ini dilewati
const blacklistedModels = new Set<string>();
let cachedGeminiModel: string | null = null;

export async function getCandidateGeminiModels(): Promise<string[]> {
    // Tanpa fetch daftar model ke Google (hemat 1 round-trip per pesan)
    const list = MODELS.filter((m) => !blacklistedModels.has(m));
    if (cachedGeminiModel && list.includes(cachedGeminiModel)) {
        return [cachedGeminiModel, ...list.filter((m) => m !== cachedGeminiModel)];
    }
    return list.length > 0 ? list : [...MODELS];
}

export async function getAvailableGeminiModel(): Promise<string> {
    const candidates = await getCandidateGeminiModels();
    return candidates[0] || "gemini-3.8-flash";
}

export function resetGeminiModelCache() {
    cachedGeminiModel = null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
        p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
}

function extractInteractionText(interaction: Interactions.Interaction): string {
    const lastStep = interaction.steps?.at(-1);
    if (!lastStep || typeof lastStep !== "object") return "";
    const rec = lastStep as Record<string, unknown>;
    if (typeof rec.text === "string" && rec.text.trim()) return rec.text.trim();
    if (Array.isArray(rec.content)) {
        return rec.content
            .map((c: unknown) => {
                if (c && typeof c === "object" && "parts" in c && Array.isArray((c as { parts: unknown[] }).parts)) {
                    return (c as { parts: { text?: string }[] }).parts.map((p) => p.text || "").join("");
                }
                return "";
            })
            .join("")
            .trim();
    }
    return "";
}
export type GenerateContentInput = Parameters<
    ReturnType<GoogleGenerativeAI["getGenerativeModel"]>["generateContent"]
>[0];

/**
 * Panggil Gemini (cepat): thinking rendah, tanpa google_search, output JSON.
 * Urutan: gemini-4-hydrogen -> gemini-3.8-flash.
 */
const RETRYABLE = /\b503\b|\b429\b|overloaded|high demand|unavailable|fetch failed|ECONNRESET|\b500\b/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function callModel(modelName: string, contents: GenerateContentInput | string): Promise<string> {
    const isHydrogen = modelName.includes("hydrogen");

    if (isHydrogen && typeof contents === "string" && genAIv2) {
        const interaction = await withTimeout(
            genAIv2.interactions.create({
                model: `models/${modelName}`,
                input: contents,
                generation_config: { max_output_tokens: 2048, thinking_level: "low" },
            }),
            HYDROGEN_TIMEOUT_MS
        );
        const text = extractInteractionText(interaction);
        if (text) return text;
        throw new Error("empty response");
    }

    const model = genAI.getGenerativeModel({
        model: modelName,
        generationConfig: {
            responseMimeType: "application/json",
            maxOutputTokens: 2048,
            // Matikan thinking pada seri 2.5 agar respons cepat (1-2 detik)
            ...(modelName.startsWith("gemini-2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        } as Record<string, unknown>,
    });
    const result = await withTimeout(
        model.generateContent(contents as GenerateContentInput),
        isHydrogen ? HYDROGEN_TIMEOUT_MS : FLASH_TIMEOUT_MS
    );
    return result.response.text().trim();
}

/**
 * Panggil Gemini: thinking rendah, tanpa google_search.
 * Urutan model: hydrogen -> 3.8-flash -> 3.8-flash-lite.
 * Error 503/429/timeout di-retry singkat (backoff) lalu pindah model.
 */
export async function generateGeminiContent(contents: GenerateContentInput | string): Promise<string> {
    const candidates = await getCandidateGeminiModels();
    let lastError: unknown = null;
    const MAX_ATTEMPTS = 2; // per model (hanya untuk 503/429)
    const startedAt = Date.now();

    for (const modelName of candidates) {
        if (Date.now() - startedAt > TOTAL_BUDGET_MS) break;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                const text = await callModel(modelName, contents);
                cachedGeminiModel = modelName;
                return text;
            } catch (err: unknown) {
                const errMsg = err instanceof Error ? err.message : String(err);
                console.warn(`[Gemini] ${modelName} percobaan ${attempt} gagal: ${errMsg.slice(-300)}`);
                lastError = err;

                if (/404|not found|no longer available|not supported|403/.test(errMsg)) {
                    blacklistedModels.add(modelName);
                    if (cachedGeminiModel === modelName) cachedGeminiModel = null;
                    break;
                }
                if (RETRYABLE.test(errMsg) && attempt < MAX_ATTEMPTS) {
                    await sleep(600 * attempt);
                    continue;
                }
                break; // pindah ke model berikutnya
            }
        }
    }

    // Putaran terakhir: semua model sibuk -> tunggu sebentar lalu coba sekali lagi
    if (Date.now() - startedAt > TOTAL_BUDGET_MS - 15000) throw lastError || new Error("Gemini timeout");
    await sleep(1000);
    for (const modelName of MODELS.slice(0, 1)) {
        try {
            const text = await callModel(modelName, contents);
            cachedGeminiModel = modelName;
            return text;
        } catch (err) {
            lastError = err;
        }
    }

    throw lastError || new Error("Semua kandidat model Gemini gagal dieksekusi.");
}






