import {
  forwardRef,
  useEffect,
  useRef,
  type FormEvent,
  type ForwardRefExoticComponent,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefAttributes,
} from "react";

import { Button } from "./button";
import { Input } from "./input";
import { useControllable } from "./internal/controllable";
import { cx } from "./internal/cx";

export interface ChatBotMobileMessage {
  id: string;
  role: "assistant" | "user";
  content: ReactNode;
}

export interface ChatBotMobileProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "defaultValue" | "onChange"> {
  /** Optional content above the conversation, such as a chat title. */
  header?: ReactNode;
  /** Messages to show in the conversation. */
  messages?: readonly ChatBotMobileMessage[];
  /** Called with the trimmed message when the user sends it. */
  onSendMessage: (message: string) => void;
  /** Whether to show an assistant typing indicator. */
  isTyping?: boolean;
  /** The draft, when controlled. */
  value?: string;
  /** The initial draft, when uncontrolled. */
  defaultValue?: string;
  /** Called as the draft changes. */
  onValueChange?: (value: string) => void;
  /** Whether the composer is disabled. */
  disabled?: boolean;
  /** The composer placeholder and accessible name. */
  placeholder?: string;
  /** What appears before the first message. */
  emptyMessage?: ReactNode;
  /** Names the conversation. */
  conversationLabel?: string;
  /** Names the button that sends the message. */
  sendLabel?: string;
  /** What's said for the typing indicator. */
  typingLabel?: string;
}

function SendIcon(): ReactElement {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4 10h12m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * A chat surface with a scrollable conversation and message composer.
 * It doesn't create a modal, sheet, trigger or other surrounding container.
 */
export const ChatBotMobile: ForwardRefExoticComponent<ChatBotMobileProps & RefAttributes<HTMLDivElement>> = /* @__PURE__ */ forwardRef<
  HTMLDivElement,
  ChatBotMobileProps
>(function ChatBotMobile({
  header,
  messages = [],
  onSendMessage,
  isTyping = false,
  value: valueProp,
  defaultValue = "",
  onValueChange,
  disabled = false,
  placeholder = "Write a message…",
  emptyMessage = "Start a conversation.",
  conversationLabel = "Conversation",
  sendLabel = "Send message",
  typingLabel = "Assistant is typing",
  className,
  ...props
}, ref) {
  const [value, setValue] = useControllable(valueProp, defaultValue, onValueChange);
  const messagesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const log = messagesRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messages, isTyping]);

  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = value.trim();
    if (!message || disabled) return;
    onSendMessage(message);
    setValue("");
  };

  return (
    <div ref={ref} className={cx("lg-chat-bot-mobile", className)} {...props}>
      {header != null && <div className="lg-chat-bot-mobile-header">{header}</div>}
      <div
        className="lg-chat-bot-mobile-messages"
        role="log"
        aria-label={conversationLabel}
        aria-live="polite"
        tabIndex={0}
        ref={messagesRef}
      >
        {messages.length === 0 && <div className="lg-chat-bot-mobile-empty">{emptyMessage}</div>}
        {messages.map((message) => (
          <div className="lg-chat-bot-mobile-message" data-role={message.role} key={message.id}>
            <div className="lg-chat-bot-mobile-bubble">{message.content}</div>
          </div>
        ))}
        {isTyping && (
          <div className="lg-chat-bot-mobile-typing" role="status">
            <span />
            <span />
            <span />
            <span className="lg-chat-bot-mobile-sr-only">{typingLabel}</span>
          </div>
        )}
      </div>
      <form className="lg-chat-bot-mobile-composer" onSubmit={send}>
        <Input
          aria-label={placeholder}
          autoComplete="off"
          disabled={disabled}
          placeholder={placeholder}
          size="lg"
          value={value}
          onValueChange={setValue}
        />
        <Button
          aria-label={sendLabel}
          disabled={disabled || !value.trim()}
          icon={<SendIcon />}
          size="lg"
          type="submit"
        />
      </form>
    </div>
  );
});
