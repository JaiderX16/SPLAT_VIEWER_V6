import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { expect, test, vi } from "vitest";

import { ChatBotMobile } from "../src";

test("renders a standalone chat surface without a dialog or trigger", () => {
  render(
    <ChatBotMobile
      header={<h2>MIA</h2>}
      messages={[{ id: "hello", role: "assistant", content: "Hello there." }]}
      onSendMessage={vi.fn()}
    />,
  );

  expect(screen.getByRole("heading", { name: "MIA" })).toBeTruthy();
  expect(screen.getByRole("log", { name: "Conversation" })).toBeTruthy();
  expect(screen.getByText("Hello there.")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open chat with MIA" })).toBeNull();
});

test("sends a trimmed draft and clears the uncontrolled composer", () => {
  const onSendMessage = vi.fn();
  const { container } = render(
    <ChatBotMobile
      messages={[{ id: "hello", role: "assistant", content: "Hello there." }]}
      onSendMessage={onSendMessage}
    />,
  );

  const input = screen.getByRole("textbox", { name: "Write a message…" }) as HTMLInputElement;
  const field = container.querySelector(".lg-chat-bot-mobile-composer > .lg-input") as HTMLElement;
  const composer = container.querySelector(".lg-chat-bot-mobile-composer") as HTMLElement;
  const chat = container.querySelector(".lg-chat-bot-mobile") as HTMLElement;
  const messages = container.querySelector(".lg-chat-bot-mobile-messages") as HTMLElement;
  const bubble = container.querySelector(".lg-chat-bot-mobile-bubble") as HTMLElement;
  const sendButton = screen.getByRole("button", { name: "Send message" });
  expect(getComputedStyle(field).maxWidth).toBe("none");
  expect(getComputedStyle(chat).gap).toBe("10px");
  expect(getComputedStyle(messages).padding).toBe("6px 12px");
  expect(getComputedStyle(bubble).padding).toBe("6px 12px");
  // Its text is as far in as a message's, and both controls are the library's own at lg.
  expect(getComputedStyle(field).getPropertyValue("--lg-control-pad").trim()).toBe("12px");
  expect(field.parentElement).toBe(composer);
  expect(sendButton.parentElement).toBe(composer);
  expect(getComputedStyle(composer).gap).toBe("10px");
  for (const control of [field, sendButton]) {
    expect(control.getAttribute("data-size")).toBe("lg");
    expect(getComputedStyle(control).getPropertyValue("--lg-control-size").trim()).toBe("44px");
  }
  expect(sendButton.getAttribute("data-icon")).toBe("only");
  expect(getComputedStyle(sendButton).flexShrink).toBe("0");
  expect(sendButton.hasAttribute("data-variant")).toBe(false);
  fireEvent.change(input, { target: { value: "  Find a park  " } });
  fireEvent.click(sendButton);

  expect(onSendMessage).toHaveBeenCalledWith("Find a park");
  expect(input.value).toBe("");
});

test("says everything in the words it's given", () => {
  const ref = createRef<HTMLDivElement>();
  render(
    <ChatBotMobile
      ref={ref}
      id="mia"
      isTyping
      onSendMessage={vi.fn()}
      placeholder="Escribe un mensaje…"
      sendLabel="Enviar mensaje"
      conversationLabel="Conversación"
      typingLabel="MIA está escribiendo"
      emptyMessage="Empieza una conversación."
    />,
  );
  expect(ref.current!.id).toBe("mia");
  expect(screen.getByRole("textbox", { name: "Escribe un mensaje…" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Enviar mensaje" })).toBeTruthy();
  expect(screen.getByRole("log", { name: "Conversación" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("MIA está escribiendo");
  expect(screen.getByText("Empieza una conversación.")).toBeTruthy();
});
