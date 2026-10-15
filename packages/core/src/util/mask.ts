/** Masks credentials in connection strings and error messages. */
export function maskCredentials(message: string): string {
  return message.replace(/:\/\/[^\s]*@/g, '://***@').replace(/((?:ssl)?password=)[^&\s]*/gi, '$1***');
}
