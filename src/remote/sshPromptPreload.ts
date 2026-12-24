/**
 * Preload of the ssh prompt window (sshPrompts.ts): fills in its static page,
 * which runs no script, and sends back the answer.
 */
import { ipcRenderer, type IpcRendererEvent } from 'electron';

/** ssh reads no more of an answer. */
const MAX_ANSWER_BYTES = 1023;
/** Until then, keys and clicks meant for the window underneath go nowhere. */
const ARMING_MS = 500;

interface SshPromptShowPayload {
  label: string;
  title: string;
  message: string;
  retry?: boolean;
}

ipcRenderer.once(
  'ssh-prompt:show',
  (
    _event: IpcRendererEvent,
    { label, title, message, retry }: SshPromptShowPayload,
  ) => {
    const [host, heading, text, note, long, input, ok, cancel] = [
      'label',
      'title',
      'message',
      'retry',
      'long',
      'answer',
      'continue',
      'cancel',
    ].map((id) => document.getElementById(id)) as [
      HTMLElement | null,
      HTMLElement | null,
      HTMLElement | null,
      HTMLElement | null,
      HTMLElement | null,
      HTMLInputElement | null,
      HTMLElement | null,
      HTMLElement | null,
    ];
    if (
      !host ||
      !heading ||
      !text ||
      !note ||
      !long ||
      !input ||
      !ok ||
      !cancel
    ) {
      return;
    }
    // As text: a host words the message, and in part the title.
    host.textContent = label;
    heading.textContent = title;
    text.textContent = message;
    text.hidden = !message;
    note.hidden = !retry;
    // Armed once writable: nothing typed or pressed before then counts.
    input.readOnly = true;
    setTimeout(() => (input.readOnly = false), ARMING_MS);
    const submit = (): void => {
      if (input.readOnly) {
        return;
      }
      // Refused here, where it can be fixed: ssh would read only part of it.
      long.hidden =
        new TextEncoder().encode(input.value).length <= MAX_ANSWER_BYTES;
      if (long.hidden) {
        void ipcRenderer.invoke('ssh-prompt:submit', input.value);
      }
    };
    const dismiss = (): void => void ipcRenderer.invoke('ssh-prompt:cancel');
    ok.addEventListener('click', submit);
    cancel.addEventListener('click', dismiss);
    input.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        submit();
      }
    });
    document.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dismiss();
      }
    });
    input.focus();
  },
);
