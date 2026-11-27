import { z } from 'zod';

export const problemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    code: z.string(),
    detail: z.string().optional(),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .describe('RFC 7807 problem details');

export type Problem = z.infer<typeof problemSchema>;

/** RFC 7807 problem body, the same shape the other two services return. */
export function problem(status: number, code: string, title: string, detail?: string): Problem {
  const body: Problem = { type: `https://eticketing.dev/problems/${code}`, title, status, code };
  if (detail !== undefined) body.detail = detail;
  return body;
}
