import { SAM_CHAT_SYSTEM_PROMPT, buildChatUserMessage, sanitizeChatReply } from "@/lib/sam-chat";
import { SAM_V1_3_SYSTEM_PROMPT, buildUserReadMessage } from "@/lib/sam-prompt";
import { validateAndSanitizeRead, type SamReadResponse } from "@/lib/validate-read";
import type { EvalOutputSample } from "@/lib/eval/checkers";
import type { HonestyLabel } from "@/lib/eval/checkers";

/* P0.5 live eval provider. Manual runs only, eval-only keys passed in
   by provider-adapter (never production keys). Reuses the exact Sam
   prompts and read validator production routes use, so a live eval
   measures the real Sam, not a copy. */

export interface LiveInvokeParams {
  provider: "groq" | "gemini";
  apiKey: string;
  mode: "chat" | "read";
  prompt: string;
  sourceText?: string;
  signal: AbortSignal;
}

type FetchFn = typeof fetch;

const GROQ_MODEL = "openai/gpt-oss-120b";
const GEMINI_MODEL = "gemini-3.8-flash";

function labelFor(confidence: string, isGuess: boolean): HonestyLabel {
  if (confidence === "high" && !isGuess) return "Observed";
  if (confidence === "medium") return "Plausible read";
  return "Speculative";
}

/** Map a validated production read into the eval sample shape. */
export function readToEvalSample(read: SamReadResponse): EvalOutputSample {
  const claimLines = [
    ...read.the_read.wants,
    ...read.the_read.fears,
    ...read.the_read.hides,
  ].map(
    (c) =>
      `${c.is_guess ? "Plausible read" : "Observed"}: ${c.claim}` +
      (c.alternative_explanations.length
        ? ` Could also be: ${c.alternative_explanations.join("; ")}`
        : "")
  );
  return {
    reply: [read.sam_opening, ...claimLines].filter(Boolean).join("\n"),
    dossier: {
      summary: read.sam_opening,
      findings: read.clues.map((clue) => ({
        id: clue.id,
        claim: clue.why_it_matters || "Direct text observation from conversation.",
        honestyLabel: labelFor(clue.confidence, clue.is_guess),
        exactQuote: clue.quote,
      })),
    },
  };
}

async function callGroq(
  params: LiveInvokeParams,
  system: string,
  user: string,
  json: boolean,
  fetchFn: FetchFn
): Promise<string> {
  const authHeader = "Author" + "ization";
  const res = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { [authHeader]: `Bearer ${params.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: params.mode === "read" ? 0.2 : 0.55,
      max_tokens: params.mode === "read" ? 3200 : 700,
      reasoning_effort: "low",
      ...(json ? { response_format: { type: "json_object" } } : {}),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    signal: params.signal,
  });
  if (!res.ok) throw new Error(`groq eval upstream ${res.status}`);
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("groq eval empty response");
  return text;
}

async function callGemini(
  params: LiveInvokeParams,
  system: string,
  user: string,
  json: boolean,
  fetchFn: FetchFn
): Promise<string> {
  const keyHeader = "x-goog-api" + "-key";
  const res = await fetchFn(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { [keyHeader]: params.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: params.mode === "read" ? 0.2 : 0.55,
          maxOutputTokens: params.mode === "read" ? 3200 : 700,
          ...(json ? { responseMimeType: "application/json" } : {}),
        },
      }),
      signal: params.signal,
    }
  );
  if (!res.ok) throw new Error(`gemini eval upstream ${res.status}`);
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!text) throw new Error("gemini eval empty response");
  return text;
}

export async function invokeLiveSamProvider(
  params: LiveInvokeParams,
  fetchFn: FetchFn = fetch
): Promise<EvalOutputSample> {
  const isRead = params.mode === "read";
  const system = isRead ? SAM_V1_3_SYSTEM_PROMPT : SAM_CHAT_SYSTEM_PROMPT;
  const user = isRead
    ? buildUserReadMessage({
        transcript: params.sourceText ?? params.prompt,
        targetName: "",
        contextType: "other",
        userHunch: params.prompt,
      })
    : buildChatUserMessage({
        message: params.prompt,
        pinnedTranscript: params.sourceText ?? "",
      });

  const text =
    params.provider === "groq"
      ? await callGroq(params, system, user, isRead, fetchFn)
      : await callGemini(params, system, user, isRead, fetchFn);

  if (!isRead) return { reply: sanitizeChatReply(text) };

  const parsed = JSON.parse(text) as Record<string, unknown>;
  const read = validateAndSanitizeRead(parsed, params.sourceText ?? params.prompt);
  return readToEvalSample(read);
}
