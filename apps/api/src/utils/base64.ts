// Chunked base64 encoding that avoids the `String.fromCharCode(...bytes)` spread,
// which throws `RangeError: Maximum call stack size exceeded` for inputs larger
// than ~65k bytes (for example, page preview images read back from R2).
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}
