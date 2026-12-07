import crypto from "node:crypto";
import fs from "node:fs";

export function readTokenOrThrow(tokenPath: string): string {
  if (!fs.existsSync(tokenPath)) {
    throw new Error(
      `Token file not found: ${tokenPath}. Run scripts/install.sh or create a 0600 token file first.`,
    );
  }
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  if (!token) {
    throw new Error(`Token file is empty: ${tokenPath}`);
  }
  return token;
}

export function createBearerVerifier(token: string): (authHeader: string | undefined) => boolean {
  const expectedBuf = Buffer.from(`Bearer ${token}`, "utf8");
  return (authHeader: string | undefined): boolean => {
    if (!authHeader) return false;
    const actualBuf = Buffer.from(authHeader, "utf8");
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  };
}
