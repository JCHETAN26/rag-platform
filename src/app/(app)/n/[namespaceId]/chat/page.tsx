"use client";

import { use, useRef, useState } from "react";

import { Button, Card, ErrorText, Textarea } from "@/components/ui";

type Source = {
  n: number;
  id: string;
  documentId: string;
  documentName: string | null;
  sequenceNumber: number;
  pageNumber: number | null;
  text: string;
};

type Message = {
  role: "user" | "assistant";
  content: string;
  /** what the model did before answering, for example the searches it ran */
  steps: string[];
  sources: Source[];
  error?: string;
};

type ChatEvent =
  | { type: "search"; query: string }
  | { type: "expand"; documentId: string; sequenceNumber: number }
  | { type: "sources"; sources: Source[] }
  | { type: "text"; delta: string }
  | { type: "discard" }
  | { type: "done" }
  | { type: "error"; message: string };

/** Answer text with [n] markers turned into buttons that open the source. */
const Answer = ({
  message,
  onCite,
}: {
  message: Message;
  onCite: (source: Source) => void;
}) => {
  const parts = message.content.split(/(\[\d+\])/g);
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {parts.map((part, i) => {
        const match = /^\[(\d+)\]$/.exec(part);
        const source = match && message.sources.find((s) => s.n === Number(match[1]));
        if (!source) return <span key={i}>{part}</span>;
        return (
          <button
            key={i}
            onClick={() => onCite(source)}
            title={source.documentName ?? source.documentId}
            aria-label={`Source ${source.n}: ${source.documentName ?? "document"}`}
            className="mx-0.5 rounded bg-accent-soft px-1.5 text-xs font-medium text-accent hover:bg-accent hover:text-white"
          >
            {source.n}
          </button>
        );
      })}
    </p>
  );
};

export default function ChatPage({
  params,
}: {
  params: Promise<{ namespaceId: string }>;
}) {
  const { namespaceId } = use(params);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openSource, setOpenSource] = useState<Source | null>(null);
  const abort = useRef<AbortController | null>(null);

  // applies a change to the assistant message being written
  const updateLast = (change: (message: Message) => Message) =>
    setMessages((all) => {
      const last = all.at(-1);
      return last?.role === "assistant" ? [...all.slice(0, -1), change(last)] : all;
    });

  const handle = (event: ChatEvent) => {
    switch (event.type) {
      case "search":
        return updateLast((m) => ({ ...m, steps: [...m.steps, `Searched for "${event.query}"`] }));
      case "expand":
        return updateLast((m) => ({ ...m, steps: [...m.steps, "Read the surrounding passages"] }));
      case "sources":
        return updateLast((m) => ({ ...m, sources: [...m.sources, ...event.sources] }));
      case "text":
        return updateLast((m) => ({ ...m, content: m.content + event.delta }));
      case "discard":
        // a remark made before a tool call: show it as a step, not as the answer
        return updateLast((m) => ({
          ...m,
          content: "",
          steps: m.content.trim() ? [...m.steps, m.content.trim()] : m.steps,
        }));
      case "error":
        return updateLast((m) => ({ ...m, error: event.message }));
    }
  };

  const send = async () => {
    const question = input.trim();
    if (!question || busy) return;

    const history = [
      ...messages
        .filter((m) => m.content)
        .map(({ role, content }) => ({ role, content })),
      { role: "user" as const, content: question },
    ];
    setMessages((all) => [
      ...all,
      { role: "user", content: question, steps: [], sources: [] },
      { role: "assistant", content: "", steps: [], sources: [] },
    ]);
    setInput("");
    setBusy(true);
    setError(null);
    abort.current = new AbortController();

    try {
      const res = await fetch(`/api/v1/namespaces/${namespaceId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
        signal: abort.current.signal,
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
      }

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) handle(JSON.parse(line) as ChatEvent);
        }
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setError(e instanceof Error ? e.message : "Chat failed");
        // drop the empty assistant placeholder
        setMessages((all) => (all.at(-1)?.content ? all : all.slice(0, -1)));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex gap-6">
      <div className="flex min-w-0 flex-1 flex-col">
        {messages.length === 0 && (
          <p className="mb-6 text-stone-500">
            Ask a question about this namespace&apos;s documents. The model searches them,
            then answers with numbered sources you can open.
          </p>
        )}

        <div className="flex flex-col gap-4" aria-live="polite">
          {messages.map((message, i) =>
            message.role === "user" ? (
              <div key={i} className="self-end rounded-lg bg-accent px-3.5 py-2 text-white">
                <p className="whitespace-pre-wrap">{message.content}</p>
              </div>
            ) : (
              <Card key={i} className="p-4">
                {message.steps.length > 0 && (
                  <ul className="mb-2 text-xs text-stone-500">
                    {message.steps.map((step, j) => (
                      <li key={j}>{step}</li>
                    ))}
                  </ul>
                )}
                {message.content ? (
                  <Answer message={message} onCite={setOpenSource} />
                ) : (
                  !message.error && <p className="text-stone-500">Working…</p>
                )}
                <ErrorText>{message.error}</ErrorText>
              </Card>
            ),
          )}
        </div>

        {/* onSubmit and not a form action: an action runs as a transition, so
            the messages it adds would be applied after the stream's updates
            and the first event would find no message to write to */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="mt-6 flex items-end gap-2"
        >
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="Ask a question"
            aria-label="Your question"
          />
          {busy ? (
            <Button type="button" variant="secondary" onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button type="submit" disabled={!input.trim()}>
              Send
            </Button>
          )}
        </form>
        <div className="mt-2">
          <ErrorText>{error}</ErrorText>
        </div>
      </div>

      {openSource && (
        <aside className="w-80 shrink-0">
          <Card className="sticky top-6 p-4">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  [{openSource.n}] {openSource.documentName ?? "Untitled"}
                </p>
                <p className="text-xs text-stone-500">
                  Chunk {openSource.sequenceNumber}
                  {openSource.pageNumber ? `, page ${openSource.pageNumber}` : ""}
                </p>
              </div>
              <button
                onClick={() => setOpenSource(null)}
                className="text-stone-500 hover:text-stone-800"
                aria-label="Close source"
              >
                Close
              </button>
            </div>
            <p className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap text-stone-700">
              {openSource.text}
            </p>
          </Card>
        </aside>
      )}
    </div>
  );
}
