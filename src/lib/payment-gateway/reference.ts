// Reference transaksi di gateway = prefix + id record kita.
// Prefix menentukan siapa yang memproses webhook-nya. Sama untuk semua gateway.

const PREFIX = { subscription: "SUB-", order: "PAY-" } as const;
export type GatewayReferenceKind = keyof typeof PREFIX;

export const toGatewayReference = (kind: GatewayReferenceKind, id: string) =>
  `${PREFIX[kind]}${id}`;

export const parseGatewayReference = (
  reference: string,
): { kind: GatewayReferenceKind; id: string } | null => {
  for (const [kind, prefix] of Object.entries(PREFIX) as [
    GatewayReferenceKind,
    string,
  ][]) {
    if (reference.startsWith(prefix))
      return { kind, id: reference.slice(prefix.length) };
  }
  return null;
};
