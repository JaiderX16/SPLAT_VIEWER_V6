import { ChatBotMobile, type ChatBotMobileMessage } from "glisse";
import { useState } from "react";

const initialMessages: ChatBotMobileMessage[] = [
  { id: "welcome", role: "assistant", content: "Hi! What would you like to find today?" },
  { id: "question", role: "user", content: "Show me nearby places." },
  { id: "answer", role: "assistant", content: "Sure. Tell me what kind of place you have in mind." },
];

export default function Example() {
  const [messages, setMessages] = useState(initialMessages);

  const sendMessage = (content: string) => {
    setMessages((current) => [...current, { id: `message-${current.length}`, role: "user", content }]);
  };

  return (
    <div style={{ position: "absolute", inset: 0, padding: 18, display: "flex" }}>
      <ChatBotMobile
        messages={messages}
        onSendMessage={sendMessage}
      />
    </div>
  );
}
