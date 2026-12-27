import { expect, open, test } from "nsh/test";

test("catalog, search, surface detail and switching collection", async () => {
  const app = await open("./Fixture.tsx",{width:1100,height:760});
  expect(app.texts()).toContain("Áo thun");
  await app.type("id:search","cotton");
  expect(app.texts()).not.toContain("Cốc");
  await app.press("Áo thun");
  expect(app.texts()).toContain("Front · 120 × 150 mm · 300 dpi");
  await app.press("Sản phẩm");
  expect(app.texts()).toContain("Đơn mẫu");
});
