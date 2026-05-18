const fs = require("fs");
const path = require("path");

const token = process.env.MAPBOX_TOKEN || process.env.MAPBOX_ACCESS_TOKEN || "";

if (!token) {
  const msg =
    "ERROR: MAPBOX_TOKEN 환경 변수가 없습니다. Netlify → Site configuration → Environment variables 에 추가하세요.";
  console.error(msg);
  if (process.env.NETLIFY || process.env.CI) {
    process.exit(1);
  }
  fs.writeFileSync(
    path.join(__dirname, "..", "config.js"),
    'window.MAPBOX_ACCESS_TOKEN = "";\n'
  );
} else {
  fs.writeFileSync(
    path.join(__dirname, "..", "config.js"),
    `window.MAPBOX_ACCESS_TOKEN = "${token}";\n`
  );
  console.log("config.js 생성 완료");
}
