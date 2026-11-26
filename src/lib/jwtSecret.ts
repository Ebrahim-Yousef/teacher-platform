export const JWT_SECRET_ERROR =
  "JWT_SECRET must be set to a value of at least 32 characters";

const MIN_JWT_SECRET_LENGTH = 32;

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (typeof secret !== "string" || secret.trim().length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(JWT_SECRET_ERROR);
  }
  return new TextEncoder().encode(secret);
}
