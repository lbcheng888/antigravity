/**
 * Minimal XSS-safe DOM builder helpers.
 */

export type ChildNode = Node | string | number | null | undefined | false;

export type AttrValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | ((ev: MouseEvent) => void)
  | ((ev: KeyboardEvent) => void)
  | ((ev: Event) => void);

export interface ElementAttrs {
  className?: string;
  onClick?: (ev: MouseEvent) => void;
  onInput?: (ev: Event) => void;
  onChange?: (ev: Event) => void;
  onKeyDown?: (ev: KeyboardEvent) => void;
  onSubmit?: (ev: SubmitEvent) => void;
  onMouseEnter?: (ev: MouseEvent) => void;
  onMouseLeave?: (ev: MouseEvent) => void;
  [key: string]: AttrValue | ((ev: SubmitEvent) => void);
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: ElementAttrs,
  children?: ChildNode[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') {
        node.className = String(value);
      } else if (key === 'onClick' && typeof value === 'function') {
        node.addEventListener('click', value as EventListener);
      } else if (key === 'onInput' && typeof value === 'function') {
        node.addEventListener('input', value as EventListener);
      } else if (key === 'onChange' && typeof value === 'function') {
        node.addEventListener('change', value as EventListener);
      } else if (key === 'onKeyDown' && typeof value === 'function') {
        node.addEventListener('keydown', value as EventListener);
      } else if (key === 'onSubmit' && typeof value === 'function') {
        node.addEventListener('submit', value as EventListener);
      } else if (key === 'onMouseEnter' && typeof value === 'function') {
        node.addEventListener('mouseenter', value as EventListener);
      } else if (key === 'onMouseLeave' && typeof value === 'function') {
        node.addEventListener('mouseleave', value as EventListener);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  if (children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (child instanceof Node) {
        node.appendChild(child);
      } else {
        node.appendChild(document.createTextNode(String(child)));
      }
    }
  }
  return node;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function formatTimestamp(ts?: string): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
