/** The browser is not signed in, so the link from the terminal has to be opened again. */
export class SignedOut extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, init).catch(() => { throw new Error('This project is not open. Run "agents" in its folder'); });
  const answer = await response.json().catch(() => null) as T & { error?: string };
  if (response.status === 401) throw new SignedOut(answer?.error);
  if (!response.ok) throw new Error(answer?.error ?? `The app answered with ${response.status}`);
  return answer;
}

export const get = <T>(path: string) => call<T>(path);
export const post = <T = null>(path: string, body: object = {}) =>
  call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
