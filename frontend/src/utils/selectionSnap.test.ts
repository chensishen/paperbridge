import { describe, expect, it } from "vitest";
import { computeSelectionUnits, snapDomSelectionToQuote } from "./selectionSnap";

describe("selectionSnap", () => {
  it("splits sentences cleanly across academic footnote superscripts", () => {
    const para =
      "All of the results in the paper can be replicated on a GPU, starting from the exact same pre-trained model.7 We describe the task-specific details in Section 4. More details can be found in Appendix A.5.";
    const res = computeSelectionUnits("Section", para, {
      prefix: "task-specific details in ",
      suffix: " 4. More details",
    });
    expect(res.sentence).toBe("We describe the task-specific details in Section 4.");
  });

  it("disambiguates repeated words using surrounding context", () => {
    const para =
      "First sentence mentions BERT early. Second sentence explains BERT fine-tuning clearly.";
    const res = computeSelectionUnits("BERT", para, {
      prefix: "sentence explains ",
      suffix: " fine-tuning clearly",
    });
    expect(res.sentence).toBe("Second sentence explains BERT fine-tuning clearly.");
  });

  it("snaps full de-hyphenated sentence/paragraph across hyphenated and subscripted PDF.js spans", () => {
    const container = document.createElement("div");
    const spanTexts = [
      "At the output, the token rep-",
      "resentations are fed into an output layer for token-",
      "level tasks, such as sequence tagging or question",
      "answering, and the ",
      "[CLS]",
      " representation is fed",
      "into an output layer for classification, such as en-",
      "tailment or sentiment analysis.",
    ];
    for (const t of spanTexts) {
      const sp = document.createElement("span");
      sp.textContent = t;
      container.appendChild(sp);
    }
    document.body.appendChild(container);

    const backendSentence =
      "At the output, the token representations are fed into an output layer for tokenlevel tasks, such as sequence tagging or question answering, and the [CLS] representation is fed into an output layer for classification, such as entailment or sentiment analysis.";

    snapDomSelectionToQuote(container, backendSentence);
    const selected = window.getSelection()?.toString() || "";
    expect(selected.startsWith("At the output")).toBe(true);
    expect(selected).toContain("token rep-");
    expect(selected).toContain("tailment or sentiment analysis");

    container.remove();
  });

  it("snaps full paragraph containing BERTBASE / BERTLARGE subscript splits and Param-eters hyphenation", () => {
    const container = document.createElement("div");
    const spanTexts = [
      "In this work, we denote the number of layers",
      "We primarily report results on two model sizes:",
      "BERT",
      "BASE",
      " (L=12, H=768, A=12, Total Param-",
      "eters=110M) and ",
      "BERT",
      "LARGE",
      " (L=24, H=1024,",
      "A=16, Total Parameters=340M).",
    ];
    for (const t of spanTexts) {
      const sp = document.createElement("span");
      sp.textContent = t;
      container.appendChild(sp);
    }
    document.body.appendChild(container);

    const backendPara =
      "In this work, we denote the number of layers We primarily report results on two model sizes: BERTBASE (L=12, H=768, A=12, Total Parameters=110M) and BERTLARGE (L=24, H=1024, A=16, Total Parameters=340M).";

    snapDomSelectionToQuote(container, backendPara);
    const selected = window.getSelection()?.toString() || "";
    expect(selected.startsWith("In this work")).toBe(true);
    expect(selected).toContain("Total Param-");
    expect(selected).toContain("Parameters=340M");

    container.remove();
  });
});
