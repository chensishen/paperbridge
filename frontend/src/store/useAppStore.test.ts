import { describe, expect, it } from "vitest";
import { flattenChapters } from "../api/client";
import { currentChapter } from "./useAppStore";
import type { Chapter } from "../types";

const chapters: Chapter[] = [
  {
    id: "method",
    paper_id: "paper",
    parent_id: null,
    title: "2 Method",
    level: 1,
    ord: 0,
    page_start: 4,
    page_end: 8,
    source: "outline",
    children: [
      {
        id: "encoder",
        paper_id: "paper",
        parent_id: "method",
        title: "2.1 Encoder",
        level: 2,
        ord: 1,
        page_start: 5,
        page_end: 6,
        source: "outline",
        children: [],
      },
    ],
  },
  {
    id: "experiments",
    paper_id: "paper",
    parent_id: null,
    title: "3 Experiments",
    level: 1,
    ord: 2,
    page_start: 9,
    page_end: 10,
    source: "outline",
    children: [],
  },
];

describe("chapter helpers", () => {
  it("flattens nested chapters in reading order", () => {
    expect(flattenChapters(chapters).map((chapter) => chapter.id)).toEqual([
      "method",
      "encoder",
      "experiments",
    ]);
  });

  it("chooses the most specific chapter for a page", () => {
    expect(currentChapter(flattenChapters(chapters), 5)?.id).toBe("encoder");
    expect(currentChapter(flattenChapters(chapters), 8)?.id).toBe("method");
    expect(currentChapter(flattenChapters(chapters), 9)?.id).toBe("experiments");
  });

  it("returns null outside all chapter ranges", () => {
    expect(currentChapter(flattenChapters(chapters), 12)).toBeNull();
  });
});
