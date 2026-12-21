import { z } from "zod";

const Url = z.string()
  .transform((input: string): string => {
    const text = input.trim();
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1].toLowerCase();

    if (scheme !== undefined && scheme !== 'ws' && scheme !== 'wss') {
      return text;
    }

    const [, host = '', rest = ''] = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/?#]*)(.*)$/i.exec(text) ?? [];

    const resolvedScheme = scheme ?? 'ws';
    const port = resolvedScheme === 'ws' && host !== '' && !/:\d+$/.test(host) ? `:3002` : '';

    return `${resolvedScheme}://${host}${port}${rest === '/' ? '' : rest}`;
  })
  .pipe(z.url({ protocol: /^wss?$/ }));

/**
 * A stemia server, either its URL, or the URL along with the token it requires
 */
const Endpoint = z.union([
  Url,
  z.object({
    url: Url,

    /**
     * Access token of the server, made by `stemia.py token add`.
     * It is not needed when the server is on a trusted, private network
     */
    token: z.string().min(1).optional()
  }).strict()
]);

export const StemiaConfig = z.object({
  /**
   * A single stemia server, shorthand of `endpoints`
   */
  endpoint: Endpoint.optional(),

  /**
   * Stemia servers, each of them separates one track at a time
   */
  endpoints: z.array(Endpoint).min(1).optional(),
  maxCacheEntries: z.int().positive().optional().default(50),

  /**
   * Where the stems are kept, the folder must not be shared with another radio
   * @default "<temp dir>/medley/stems"
   */
  workingDir: z.string().min(1).optional(),

  /**
   * A stem is only worth having if the track is going to be heard for at least this long once the stem is ready, in seconds
   */
  minRemainingSeconds: z.number().nonnegative().optional().default(30)
})
  .strict()
  .refine(({ endpoint, endpoints }) => endpoint !== undefined || endpoints !== undefined, {
    message: "Either `endpoint` or `endpoints` is required"
  });

export type StemiaConfig = z.infer<typeof StemiaConfig>;

/**
 * All configured endpoints, without duplicates, the first one of an URL is the one which counts
 */
export const getStemiaEndpoints = ({ endpoint, endpoints }: StemiaConfig): { url: string; token?: string }[] => {
  const all = [
    ...(endpoint ? [endpoint] : []),
    ...(endpoints ?? [])
  ].map((e) => typeof e === 'string' ? { url: e } : e);

  return all.filter((e, index) => all.findIndex(({ url }) => url === e.url) === index);
};
