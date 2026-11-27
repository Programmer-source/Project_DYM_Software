import { handle } from '../server/router';

export default async function main(req: any, res: any) {
  const out = await handle({ method: req.method, url: req.url, headers: req.headers, body: req.body });
  res.statusCode = out.status;
  for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
  res.end(out.body);
}
