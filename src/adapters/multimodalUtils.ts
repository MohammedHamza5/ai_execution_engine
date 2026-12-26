import { NormalizedImagePart, MessageContentPart } from "./types.js";

const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

const MAX_BASE64_LENGTH = 3_500_000; // ~2.6 MB raw image bytes ceiling

export function parseImageUrlOrDataUri(rawUrl: string): NormalizedImagePart {
  const trimmed = rawUrl.trim();
  const dataUriMatch = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (dataUriMatch) {
    const rawMime = dataUriMatch[1].toLowerCase();
    const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
      throw new Error(`Unsupported image MIME type: ${mimeType}`);
    }
    const cleanBase64 = dataUriMatch[2].replace(/\s+/g, "");
    if (cleanBase64.length > MAX_BASE64_LENGTH) {
      throw new Error(
        `Image payload exceeds maximum allowed size (${Math.round(cleanBase64.length / 1024)} KB base64)`
      );
    }
    return {
      mimeType,
      base64Data: cleanBase64,
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return {
      mimeType: "image/jpeg",
      url: trimmed,
    };
  }

  throw new Error("Invalid image_url: must be a base64 data:image/... URI or an HTTPS URL");
}

export function extractTextFromContent(content: string | readonly MessageContentPart[]): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export function extractImagesFromContent(
  content: string | readonly MessageContentPart[]
): NormalizedImagePart[] {
  if (typeof content === "string" || !Array.isArray(content)) {
    return [];
  }
  const images: NormalizedImagePart[] = [];
  for (const part of content) {
    if (part.type === "image_url" && part.image_url?.url) {
      images.push(parseImageUrlOrDataUri(part.image_url.url));
    }
  }
  return images;
}

export function toOpenAIMultimodalContent(
  prompt: string,
  images?: readonly NormalizedImagePart[]
): string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> {
  if (!images || images.length === 0) {
    return prompt;
  }
  const parts: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [
    { type: "text", text: prompt },
  ];
  for (const img of images) {
    const url = img.base64Data ? `data:${img.mimeType};base64,${img.base64Data}` : img.url;
    if (url) {
      parts.push({
        type: "image_url",
        image_url: { url },
      });
    }
  }
  return parts;
}
