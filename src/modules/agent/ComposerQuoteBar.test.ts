import { describe, expect, it } from "vitest";
import { formatQuotedPrompt } from "./ComposerQuoteBar";

describe("formatQuotedPrompt", () => {
  it("returns body unchanged when there are no quotes", () => {
    expect(formatQuotedPrompt([], "解释一下这段逻辑")).toBe("解释一下这段逻辑");
  });

  it("formats single and multi-line quotes as markdown blockquotes before prompt", () => {
    const out = formatQuotedPrompt(
      [
        { id: "q1", text: "line 1\nline 2" },
        { id: "q2", text: "second excerpt" },
      ],
      "为什么这里会触发重绘？",
    );
    expect(out).toBe("> line 1\n> line 2\n\n> second excerpt\n\n为什么这里会触发重绘？");
  });

  it("allows sending pure quotes when body is blank", () => {
    expect(formatQuotedPrompt([{ id: "q1", text: "only quote" }], "   ")).toBe(
      "> only quote",
    );
  });
});
