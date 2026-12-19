import { createLiveModel } from "@future-agi/omega-core/testing";

export function createGeminiModel() {
  if (!process.env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY is required. Add it to .env before starting issue triage.");
  }
  return createLiveModel("google:gemini-3.5-flash-lite");
}
