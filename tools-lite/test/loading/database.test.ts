import { describe, expect, test } from "vitest";

import { appendVersionToUrl } from "../../src/loading/database/database";

describe("loading/database", () => {
	describe("appendVersionToUrl", () => {
		test("should append the manifest version as a query parameter", () => {
			expect(appendVersionToUrl("https://cdn.example.com/scene/desert-eagle.babylon", 1798128477105)).toBe(
				"https://cdn.example.com/scene/desert-eagle.babylon?v=1798128477105"
			);
		});

		test("should preserve existing query parameters and hash fragments", () => {
			expect(appendVersionToUrl("https://cdn.example.com/scene/a.babylon?token=abc#part", 42)).toBe("https://cdn.example.com/scene/a.babylon?token=abc&v=42#part");
		});

		test("should leave the url untouched when version is null or scheme is data/blob", () => {
			expect(appendVersionToUrl("https://cdn.example.com/scene/a.babylon", null)).toBe("https://cdn.example.com/scene/a.babylon");
			expect(appendVersionToUrl("blob:https://example.com/1234", 42)).toBe("blob:https://example.com/1234");
			expect(appendVersionToUrl("data:application/octet-stream;base64,AA==", 42)).toBe("data:application/octet-stream;base64,AA==");
		});
	});
});
