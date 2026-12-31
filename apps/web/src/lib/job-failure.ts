/** Why a provider refused a job: a real person or other sensitive content in its input image, sound it made that may break copyright, a picture or clip Google
 * withheld under its safety rules, or a Motion Control input the model cannot read (no whole upper body in the image or the video, or too little motion in the video). `provider_down`: the model's own server failed, so the same inputs may pass on a retry. */
export type FailureReason = 'real_person' | 'sensitive_input' | 'output_audio' | 'output_safety' | 'upper_body_image' | 'upper_body_video' | 'motion_short' | 'provider_down';

// BytePlus answers a refused input photo with `InputImageSensitiveContentDetected.<Kind>`, either as a create 400 or as a failed task.
const BYTEPLUS_INPUT_REFUSAL = /\bInputImageSensitiveContentDetected(?:\.(\w+))?/;
// A clip with sound fails with `OutputAudioSensitiveContentDetected.<Kind>` when the sound it made may break copyright (the canary of 2026-11-08); nothing is billed.
const BYTEPLUS_AUDIO_REFUSAL = /\bOutputAudioSensitiveContentDetected(?:\.\w+)?/;

// fal answers a refused input photo with an HTTP 422 whose detail has `"type":"content_policy_violation"`; its message names real people's likenesses when that is why (the Seedance 2.5 job of 2026-11-14).
const FAL_POLICY_REFUSAL = /"type":\s*"content_policy_violation"/;
const FAL_REAL_PERSON = /likenesses? of real people/i;

// fal's Kling Motion Control answers an input it cannot read with an HTTP 422 naming what is missing (11 jobs on prod by 2026-11-15; the one retry failed the same way).
const FAL_NO_UPPER_BODY = /No complete upper body detected in the (image|video)/;
const FAL_MOTION_TOO_SHORT = /continuous valid motion is too short/;

// Google withholds what it made under its safety rules: a Vertex Omni clip fails with "...violates Google's Responsible AI practices" (2 prod jobs by 2026-11-28), and a
// Gemini image answers without one, its candidate's finishReason (or the prompt's blockReason) naming the rule.
const GOOGLE_VIDEO_SAFETY = /violates Google's Responsible AI practices/;
const GOOGLE_IMAGE_SAFETY = /"(?:finishReason|blockReason)":"(IMAGE_SAFETY|SAFETY|PROHIBITED_CONTENT|IMAGE_PROHIBITED_CONTENT|BLOCKLIST)"/;

// fal's result for a request whose model server failed (504 downstream_service_unavailable, three prod jobs of 2026-12-29 and 30).
const FAL_SERVER_ERROR = /^fal result: (HTTP 5\d\d|runner_\w+|startup_timeout)\b/;

/** The refusals a fal twin may get past: it takes a real person's photo, and makes its own sound. */
export const TWIN_REASONS: readonly string[] = ['real_person', 'output_audio'];

/** Reads a stored `jobs.error` for a provider refusal: the reason code and a short provider line for Admins, else null. */
export function providerRefusal(error: string | null): { reason: FailureReason; detail: string } | null {
  const audio = error?.match(BYTEPLUS_AUDIO_REFUSAL);
  if (audio) return { reason: 'output_audio', detail: `byteplus · ${audio[0]}` };
  const m = error?.match(BYTEPLUS_INPUT_REFUSAL);
  if (m) return { reason: m[1] === 'PrivacyInformation' ? 'real_person' : 'sensitive_input', detail: `byteplus · ${m[0]}` };
  const body = error?.match(FAL_NO_UPPER_BODY);
  if (body) return { reason: body[1] === 'video' ? 'upper_body_video' : 'upper_body_image', detail: `fal · no complete upper body in the ${body[1]}` };
  if (error && FAL_MOTION_TOO_SHORT.test(error)) return { reason: 'motion_short', detail: 'fal · motion too short' };
  if (error && GOOGLE_VIDEO_SAFETY.test(error)) return { reason: 'output_safety', detail: 'vertex · Responsible AI' };
  const down = error?.match(FAL_SERVER_ERROR);
  if (down) return { reason: 'provider_down', detail: `fal · ${down[1]}` };
  const google = error?.match(GOOGLE_IMAGE_SAFETY);
  if (google) return { reason: 'output_safety', detail: `vertex · ${google[1]}` };
  return error && FAL_POLICY_REFUSAL.test(error) ? { reason: FAL_REAL_PERSON.test(error) ? 'real_person' : 'sensitive_input', detail: 'fal · content_policy_violation' } : null;
}
