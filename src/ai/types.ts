export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiCompletion {
  content: string;
  model: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  complete(messages: AiMessage[]): Promise<AiCompletion>;
}
