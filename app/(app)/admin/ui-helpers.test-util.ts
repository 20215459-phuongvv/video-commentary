import { act } from 'react';

export const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
export const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
export const byLabel = (c: HTMLElement, label: string) => c.querySelector(`[aria-label="${label}"]`) as HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement;
export const buttonByText = (c: ParentNode, text: string) => [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
export async function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}
export const click = (el: Element | undefined | null) => act(async () => { (el as HTMLElement).click(); });
