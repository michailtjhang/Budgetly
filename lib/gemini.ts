import { GoogleGenerativeAI } from "@google/generative-ai";
import { GoogleGenAI } from "@google/genai";
import type { Interactions } from "@google/genai";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
export const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
export const genAIv2 = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

// Model yang dipakai: gemini-4-hydrogen (utama) dengan fallback gemini-3.8-flash.
const MODELS = ["gemini-4-hydrogen", "gemini-3.8-flash"];
const HYDROGEN_TIMEOUT_MS = 15000;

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
export async function generateGeminiContent(contents: GenerateContentInput | string): Promise<string> {
    const candidates = await getCandidateGeminiModels();
    let lastError: unknown = null;

    for (const modelName of candidates) {
        const isHydrogen = modelName.includes("hydrogen");

        // Teks murni + hydrogen: Interactions API, thinking rendah, tanpa tools
        if (isHydrogen && typeof contents === "string" && genAIv2) {
            try {
                const interaction = await withTimeout(
                    genAIv2.interactions.create({
                        model: `models/${modelName}`,
                        input: contents,
                        generation_config: {
                            max_output_tokens: 2048,
                            thinking_level: "low",
                        },
                    }),
                    HYDROGEN_TIMEOUT_MS
                );
                const text = extractInteractionText(interaction);
                if (text) {
                    cachedGeminiModel = modelName;
                    return text;
                }
            } catch (err: unknown) {
                const errMsg = err instanceof Error ? err.message : String(err);
                console.warn(`[Gemini] ${modelName} (interactions) gagal: ${errMsg}`);
                lastError = err;
                if (/404|not found|400|403/.test(errMsg)) blacklistedModels.add(modelName);
                continue; // langsung ke model berikutnya (jangan coba ulang model sama)
            }
        }

        try {
            const model = genAI.getGenerativeModel({
                model: modelName,
                generationConfig: { responseMimeType: "application/json", maxOutputTokens: 2048 },
            });
            const result = await withTimeout(
                model.generateContent(contents as GenerateContentInput),
                isHydrogen ? HYDROGEN_TIMEOUT_MS : 30000
            );
            cachedGeminiModel = modelName;
            return result.response.text().trim();
        } catch (err: unknown) {
            const errMsg = err instanceof Error ? err.message : String(err);
            console.warn(`[Gemini] ${modelName} gagal: ${errMsg}`);
            lastError = err;
            if (/404|not found|no longer available|not supported/.test(errMsg)) {
                blacklistedModels.add(modelName);
                if (cachedGeminiModel === modelName) cachedGeminiModel = null;
            }
        }
    }

    throw lastError || new Error("Semua kandidat model Gemini gagal dieksekusi.");
}
