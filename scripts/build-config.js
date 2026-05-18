const fs = require("fs");
const path = require("path");

const token = process.env.MAPBOX_TOKEN || process.env.MAPBOX_ACCESS_TOKEN || "";

if (!token) {
  console.warn("WARN: MAPBOX_TOKEN 환경 변수가 없습니다. Netlify 대시보드에 설정하세요.");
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
