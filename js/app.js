const DAY_COLORS = {
  1: "#15803d",
  2: "#1d4ed8",
  3: "#7e22ce",
  4: "#c2410c",
  5: "#b91c1c",
};

const TYPE_LABELS = {
  start: "출발",
  desert: "사막",
  city: "도시",
  camp: "캠프",
  lake: "호수",
  volcano: "화산",
  tent: "텐트",
  hot_spring: "온천",
  waterfall: "폭포",
  monastery: "사원",
  resort: "리조트",
};

const ROAD_FACTOR = 1.35;
const AVG_SPEED_KMH = 45;

const navState = {
  map: null,
  route: [],
  directions: null,
  activeLeg: 0,
  markersByIndex: {},
};

const gpsState = {
  watchId: null,
  active: false,
  follow: true,
  position: null,
  marker: null,
  arrivedNotified: -1,
};

const driveState = {
  active: false,
  currentStepIndex: 0,
};

const ARRIVAL_KM = 0.5;

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeLegEstimate(from, to) {
  const straightKm = haversineKm(from.lat, from.lng, to.lat, to.lng);
  const roadKm = straightKm * ROAD_FACTOR;
  const driveMinutes = (roadKm / AVG_SPEED_KMH) * 60;
  return { roadKm, driveMinutes, fromDirections: false, steps: [] };
}

function legFromApi(apiLeg) {
  return {
    roadKm: apiLeg.distance / 1000,
    driveMinutes: apiLeg.duration / 60,
    fromDirections: true,
    geometry: apiLeg.geometry,
    steps: (apiLeg.steps || []).map((step) => ({
      instruction: step.maneuver?.instruction || "",
      distance: step.distance,
      duration: step.duration,
      name: step.name || "",
      maneuverType: step.maneuver?.type || "",
      modifier: step.maneuver?.modifier || "",
      location: step.maneuver?.location || null,
    })),
  };
}

function formatKm(km) {
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

function formatDriveTime(minutes) {
  const m = Math.round(minutes);
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (rest === 0) return `${h}시간`;
  return `${h}시간 ${rest}분`;
}

function formatLegLabel(leg) {
  const approx = leg.fromDirections ? "" : "약 ";
  return `${approx}${formatKm(leg.roadKm)} · ${formatDriveTime(leg.driveMinutes)}`;
}

function enrichRouteWithEstimates(route) {
  return route.map((stop, index) => ({
    ...stop,
    leg: index > 0 ? computeLegEstimate(route[index - 1], stop) : null,
  }));
}

function applyDirectionsToRoute(route, directions) {
  const legs = directions?.routes?.[0]?.legs;
  if (!legs) return enrichRouteWithEstimates(route);

  return route.map((stop, index) => ({
    ...stop,
    leg: index > 0 ? legFromApi(legs[index - 1]) : null,
  }));
}

async function fetchDrivingDirections(route, token) {
  const coords = route.map((s) => `${s.lng},${s.lat}`).join(";");
  const params = new URLSearchParams({
    access_token: token,
    geometries: "geojson",
    overview: "full",
    steps: "true",
    annotations: "distance,duration",
    language: "ko",
  });

  const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${coords}?${params}`;
  const res = await fetch(url);
  const data = await res.json();

  // 성공 응답에도 code: "Ok" 가 포함됨 — Ok 가 아닐 때만 오류
  if (!res.ok) {
    throw new Error(data.message || `HTTP ${res.status}`);
  }
  if (data.code && data.code !== "Ok") {
    throw new Error(data.message || data.code);
  }
  if (!data.routes?.length) {
    throw new Error("경로 결과가 비어 있습니다.");
  }
  return data;
}

function hideTokenBanner() {
  document.getElementById("token-banner")?.classList.add("hidden");
}

function getToken() {
  if (window.MAPBOX_ACCESS_TOKEN && !window.MAPBOX_ACCESS_TOKEN.includes("여기에")) {
    return window.MAPBOX_ACCESS_TOKEN;
  }
  const stored = localStorage.getItem("mapbox_token");
  if (stored?.startsWith("pk.")) return stored;
  return "";
}

function saveToken(token) {
  localStorage.setItem("mapbox_token", token);
}

function setRouteLoading(loading, message) {
  const el = document.getElementById("route-loading");
  if (!el) return;
  el.classList.toggle("visible", loading);
  if (message) el.querySelector(".route-loading-text").textContent = message;
}

function showRouteSuccess() {
  const el = document.getElementById("route-success");
  if (!el) return;
  el.classList.add("visible");
  window.clearTimeout(showRouteSuccess._timer);
  showRouteSuccess._timer = window.setTimeout(() => el.classList.remove("visible"), 4500);
}

function setOfflineBanner(message, visible = true) {
  const el = document.getElementById("offline-banner");
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("hidden", !visible);
}

function updateOfflineStatusUI(pack) {
  const el = document.getElementById("offline-status");
  if (!el) return;
  if (!pack) {
    el.textContent = "오프라인 패키지: 없음";
    el.classList.remove("is-ready");
    return;
  }
  const when = new Date(pack.savedAt).toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  el.textContent = `오프라인 패키지: 저장됨 (${when})`;
  el.classList.add("is-ready");
}

async function saveOfflinePackage(rawRoute) {
  if (!navState.directions || !navState.route?.length) {
    alert("먼저 인터넷에서 실제 도로 경로가 로드된 뒤 저장해 주세요.");
    return;
  }

  const pack = {
    version: 1,
    savedAt: new Date().toISOString(),
    rawRoute,
    directions: navState.directions,
    route: navState.route,
  };

  await OfflineStore.save(pack);
  updateOfflineStatusUI(pack);
  setOfflineBanner("오프라인 패키지 저장 완료 · 인터넷 없이도 경로·안내 사용 가능", true);
  window.setTimeout(() => setOfflineBanner("", false), 4000);
}

async function applyOfflinePackage(map, pack) {
  navState.directions = pack.directions;
  navState.route = pack.route;

  updateTripSummary(pack.route, false);
  refreshPopups(pack.route);
  buildSidebar(pack.route, map);

  if (map.isStyleLoaded()) {
    drawDrivingRoute(map, pack.directions);
    removeEstimateLines(map);
  } else {
    map.once("load", () => {
      drawDrivingRoute(map, pack.directions);
      removeEstimateLines(map);
    });
  }

  const bounds = new mapboxgl.LngLatBounds();
  pack.directions.routes[0].geometry.coordinates.forEach((c) => bounds.extend(c));
  map.fitBounds(bounds, { padding: 80, maxZoom: 7, duration: 0 });

  setOfflineBanner("오프라인 모드 · 저장된 경로·턴 안내 사용 중 (지도 타일은 제한될 수 있음)", true);
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

function isPhoneLike() {
  return (
    window.matchMedia("(max-width: 900px)").matches ||
    window.matchMedia("(pointer: coarse)").matches ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  );
}

function isNetlifyHost() {
  return /\.netlify\.app$/i.test(window.location.hostname);
}

function setupMobileUI() {
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const menuBtn = document.getElementById("menu-toggle");
  const desktopHint = document.getElementById("desktop-hint");

  const syncDesktopHint = () => {
    if (!desktopHint) return;
    const show = !isPhoneLike() && window.matchMedia("(min-width: 901px)").matches;
    desktopHint.classList.toggle("hidden", !show);
  };
  syncDesktopHint();
  window.matchMedia("(min-width: 901px)").addEventListener("change", syncDesktopHint);

  document.getElementById("desktop-hint-close")?.addEventListener("click", () => {
    desktopHint?.classList.add("hidden");
    localStorage.setItem("desktop_hint_dismissed", "1");
  });
  if (localStorage.getItem("desktop_hint_dismissed")) {
    desktopHint?.classList.add("hidden");
  }

  const closeSidebar = () => {
    sidebar?.classList.remove("is-open");
    backdrop?.classList.add("hidden");
  };

  const openSidebar = () => {
    sidebar?.classList.add("is-open");
    backdrop?.classList.remove("hidden");
  };

  menuBtn?.addEventListener("click", () => {
    if (sidebar?.classList.contains("is-open")) closeSidebar();
    else openSidebar();
  });

  backdrop?.addEventListener("click", closeSidebar);
  window.closeRouteMenu = closeSidebar;
}

function setupInstallHint() {
  const el = document.getElementById("install-hint");
  if (!el) return;

  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isMobile = window.matchMedia("(max-width: 900px)").matches;

  if (!isMobile || isStandalone || localStorage.getItem("install_hint_dismissed")) return;

  el.classList.remove("hidden");
  document.getElementById("install-hint-close")?.addEventListener("click", () => {
    el.classList.add("hidden");
    localStorage.setItem("install_hint_dismissed", "1");
  });

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    window.deferredInstallPrompt = e;
    el.classList.remove("hidden");
  });
}

function isMobileDevice() {
  return window.matchMedia("(max-width: 900px)").matches || "ontouchstart" in window;
}

function setupOfflineControls(rawRoute) {
  document.getElementById("offline-save")?.addEventListener("click", async () => {
    try {
      await saveOfflinePackage(rawRoute);
    } catch (err) {
      alert(`저장 실패: ${err.message}`);
    }
  });

  window.addEventListener("online", () => {
    setOfflineBanner("인터넷 연결됨", true);
    window.setTimeout(() => setOfflineBanner("", false), 2500);
  });

  window.addEventListener("offline", () => {
    setOfflineBanner("오프라인 · 저장된 데이터로 동작합니다", true);
  });

  OfflineStore.load().then(updateOfflineStatusUI).catch(() => {});
}

function showMapError(message) {
  const el = document.getElementById("map-error");
  if (!el) return;
  el.textContent = message;
  el.classList.add("visible");
}

function updateTripSummary(route, isEstimate) {
  const el = document.getElementById("trip-summary");
  if (!el) return;

  let totalKm = 0;
  let totalMinutes = 0;
  route.forEach((stop) => {
    if (stop.leg) {
      totalKm += stop.leg.roadKm;
      totalMinutes += stop.leg.driveMinutes;
    }
  });

  if (isEstimate) {
    el.textContent = `전체 추정: ${formatKm(totalKm)} · 약 ${formatDriveTime(totalMinutes)} (도로 계산 중…)`;
    el.classList.add("is-estimate");
    el.classList.remove("is-ready");
  } else {
    const hasRoad = route.some((s) => s.leg?.fromDirections);
    el.textContent = hasRoad
      ? `전체 도로 기준: ${formatKm(totalKm)} · ${formatDriveTime(totalMinutes)} ✓`
      : `전체 추정: ${formatKm(totalKm)} · 약 ${formatDriveTime(totalMinutes)}`;
    el.classList.toggle("is-estimate", !hasRoad);
    el.classList.toggle("is-ready", hasRoad);
  }
}

function createMarkerElement(index, day) {
  const color = DAY_COLORS[day] || "#475569";
  const el = document.createElement("div");
  el.className = "route-marker";
  el.style.setProperty("--marker-color", color);
  el.textContent = String(index + 1);
  el.setAttribute("aria-label", `정거장 ${index + 1}`);
  return el;
}

function createPopupHTML(stop) {
  const color = DAY_COLORS[stop.day] || "#475569";
  const typeLabel = TYPE_LABELS[stop.type] || stop.type;
  let legHtml = `<span class="route-popup-leg route-popup-leg--start">여행 출발지</span>`;
  if (stop.leg) {
    const tag = stop.leg.fromDirections ? "실제 도로" : "직선 추정";
    legHtml = `<span class="route-popup-leg">이전 지점 → ${formatLegLabel(stop.leg)} <em>(${tag})</em></span>`;
  }
  return `
    <div class="route-popup" style="--day-color:${color}">
      <span class="route-popup-day">Day ${stop.day}</span>
      <strong class="route-popup-name">${stop.name}</strong>
      <span class="route-popup-type">${typeLabel}</span>
      <span class="route-popup-date">${stop.date}</span>
      ${legHtml}
    </div>
  `;
}

function refreshPopups(route) {
  route.forEach((stop, index) => {
    const marker = navState.markersByIndex[index];
    if (marker?.getPopup()) {
      marker.getPopup().setHTML(createPopupHTML(stop));
    }
  });
}

function openNavLeg(legIndex) {
  const panel = document.getElementById("nav-panel");
  if (!panel || legIndex < 0 || legIndex >= navState.route.length - 1) return;

  navState.activeLeg = legIndex;
  const from = navState.route[legIndex];
  const to = navState.route[legIndex + 1];
  const leg = to.leg;

  document.getElementById("nav-from").textContent = from.name;
  document.getElementById("nav-to").textContent = to.name;
  document.getElementById("nav-meta").textContent = leg
    ? `${formatLegLabel(leg)}${leg.fromDirections ? " · 실제 도로" : " · 추정"}`
    : "";

  const stepsEl = document.getElementById("nav-steps");
  stepsEl.innerHTML = "";

  const steps = (leg?.steps || []).filter((s) => s.distance > 0 || s.instruction);

  if (leg && leg.roadKm < 0.1) {
    const li = document.createElement("li");
    li.className = "nav-step-empty";
    li.textContent = "같은 위치 — 이동 없음 (체류)";
    stepsEl.appendChild(li);
  } else if (steps.length) {
    steps.forEach((step, i) => {
      const li = document.createElement("li");
      const dist =
        step.distance >= 1000
          ? `${(step.distance / 1000).toFixed(1)} km`
          : `${Math.round(step.distance)} m`;
      li.innerHTML = `<span class="nav-step-num">${i + 1}</span><span class="nav-step-text">${step.instruction || "진행"}</span><span class="nav-step-dist">${dist}</span>`;
      stepsEl.appendChild(li);
    });
  } else {
    const li = document.createElement("li");
    li.className = "nav-step-empty";
    li.textContent = "상세 안내 없음 (같은 위치이거나 추정 구간)";
    stepsEl.appendChild(li);
  }

  panel.classList.remove("hidden");
  highlightActiveLegOnMap(legIndex);

  if (gpsState.position) {
    updateGpsNavInfo(gpsState.position.lat, gpsState.position.lng);
  } else {
    const dest = getNavDestination();
    if (dest) document.getElementById("gps-dest").textContent = `목적지: ${dest.stop.name}`;
  }

  document.getElementById("nav-prev-leg").disabled = legIndex === 0;
  document.getElementById("nav-next-leg").disabled = legIndex >= navState.route.length - 2;
}

function highlightActiveLegOnMap(legIndex) {
  const map = navState.map;
  if (!map || !navState.directions) return;

  const apiLeg = navState.directions.routes[0].legs[legIndex];
  if (!apiLeg?.geometry) return;

  const feature = {
    type: "Feature",
    geometry: apiLeg.geometry,
    properties: { legIndex },
  };

  if (map.getSource("active-leg")) {
    map.getSource("active-leg").setData(feature);
  }

  if (driveState.active) return;

  const bounds = new mapboxgl.LngLatBounds();
  apiLeg.geometry.coordinates.forEach((c) => bounds.extend(c));
  map.fitBounds(bounds, { padding: 70, maxZoom: 11, duration: 700 });
}

function buildSidebar(route, map) {
  const list = document.getElementById("day-list");
  list.innerHTML = "";

  const byDay = route.reduce((acc, stop, index) => {
    if (!acc[stop.day]) acc[stop.day] = [];
    acc[stop.day].push({ ...stop, index });
    return acc;
  }, {});

  Object.keys(byDay)
    .sort((a, b) => Number(a) - Number(b))
    .forEach((day) => {
      const group = document.createElement("section");
      group.className = "day-group";

      const title = document.createElement("h3");
      title.className = "day-group-title";
      title.innerHTML = `<span class="day-dot" style="background:${DAY_COLORS[day]}"></span><span style="color:${DAY_COLORS[day]}">Day ${day}</span> · ${byDay[day][0].date}`;
      group.appendChild(title);

      let dayKm = 0;
      let dayMinutes = 0;

      byDay[day].forEach((stop) => {
        if (stop.leg) {
          dayKm += stop.leg.roadKm;
          dayMinutes += stop.leg.driveMinutes;

          const seg = document.createElement("button");
          seg.type = "button";
          seg.className = "segment-leg segment-leg-btn";
          seg.style.setProperty("--day-color", DAY_COLORS[day]);
          seg.title = "구간 네비게이션 열기";
          seg.innerHTML = `
            <span class="segment-leg-line" aria-hidden="true"></span>
            <span class="segment-leg-text">${formatLegLabel(stop.leg)}</span>
            <span class="segment-leg-nav">▶ 안내 시작</span>
          `;
          seg.addEventListener("click", () => startDriveMode(stop.index - 1));
          group.appendChild(seg);
        }

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "stop-item";
        btn.dataset.index = String(stop.index);
        btn.innerHTML = `
          <span class="stop-index" style="background:${DAY_COLORS[day]};color:#fff">${stop.index + 1}</span>
          <span class="stop-body">
            <strong>${stop.name}</strong>
            <span>${TYPE_LABELS[stop.type] || stop.type}</span>
          </span>
        `;
        btn.addEventListener("click", () => {
          document.querySelectorAll(".stop-item").forEach((el) => el.classList.remove("active"));
          btn.classList.add("active");
          map.flyTo({ center: [stop.lng, stop.lat], zoom: 9, duration: 1200 });
          const marker = navState.markersByIndex[stop.index];
          if (marker) marker.togglePopup();
          if (stop.index > 0) openNavLeg(stop.index - 1);
          window.closeRouteMenu?.();
        });
        group.appendChild(btn);
      });

      if (dayKm > 0) {
        const summary = document.createElement("p");
        summary.className = "day-summary";
        summary.style.setProperty("--day-color", DAY_COLORS[day]);
        const tag = route.some((s) => s.day === Number(day) && s.leg?.fromDirections) ? "" : "약 ";
        summary.textContent = `Day ${day} 합계: ${tag}${formatKm(dayKm)} · ${tag}${formatDriveTime(dayMinutes)}`;
        group.appendChild(summary);
      }

      list.appendChild(group);
    });
}

function setupNavControls() {
  document.getElementById("nav-close")?.addEventListener("click", () => {
    document.getElementById("nav-panel")?.classList.add("hidden");
  });

  document.getElementById("nav-prev-leg")?.addEventListener("click", () => {
    openNavLeg(navState.activeLeg - 1);
  });

  document.getElementById("nav-next-leg")?.addEventListener("click", () => {
    openNavLeg(navState.activeLeg + 1);
  });

  document.getElementById("nav-start-drive")?.addEventListener("click", () => {
    startDriveMode(navState.activeLeg);
  });
}

function createUserLocationMarker() {
  const el = document.createElement("div");
  el.className = "user-location-marker";
  el.innerHTML = '<span class="user-location-pulse"></span><span class="user-location-dot"></span>';
  return el;
}

function circlePolygon(lng, lat, radiusKm, points = 64) {
  const coords = [];
  const dx = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  const dy = radiusKm / 110.574;
  for (let i = 0; i < points; i += 1) {
    const theta = (i / points) * 2 * Math.PI;
    coords.push([lng + dx * Math.cos(theta), lat + dy * Math.sin(theta)]);
  }
  coords.push(coords[0]);
  return { type: "Polygon", coordinates: [coords] };
}

function ensureGpsLayers(map) {
  if (map.getSource("gps-accuracy")) return;

  map.addSource("gps-accuracy", {
    type: "geojson",
    data: { type: "Feature", geometry: { type: "Polygon", coordinates: [[]] } },
  });

  map.addLayer({
    id: "gps-accuracy-fill",
    type: "fill",
    source: "gps-accuracy",
    paint: { "fill-color": "#3b82f6", "fill-opacity": 0.15 },
  });

  map.addLayer({
    id: "gps-accuracy-line",
    type: "line",
    source: "gps-accuracy",
    paint: { "line-color": "#3b82f6", "line-width": 1.5, "line-opacity": 0.5 },
  });
}

function updateGpsAccuracyCircle(map, lng, lat, accuracyM) {
  if (!map.getSource("gps-accuracy")) return;
  const radiusKm = Math.max(accuracyM / 1000, 0.05);
  map.getSource("gps-accuracy").setData({
    type: "Feature",
    geometry: circlePolygon(lng, lat, radiusKm),
  });
}

function getNavDestination() {
  const route = navState.route;
  if (!route.length) return null;
  const idx = Math.min(navState.activeLeg + 1, route.length - 1);
  return { stop: route[idx], index: idx };
}

function formatDistanceKm(km) {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return formatKm(km);
}

function updateGpsUI() {
  const btn = document.getElementById("gps-toggle");
  const status = document.getElementById("gps-status");
  const panel = document.getElementById("gps-panel");
  if (!btn || !status) return;

  if (gpsState.active) {
    btn.textContent = "⏹ 추적 중지";
    btn.classList.add("is-active");
    panel?.classList.add("is-tracking");
    status.textContent = gpsState.position
      ? `GPS 연결됨 · 정확도 ±${Math.round(gpsState.position.accuracy)}m`
      : "GPS 신호 찾는 중…";
  } else {
    btn.textContent = "📍 위치 추적 시작";
    btn.classList.remove("is-active");
    panel?.classList.remove("is-tracking");
    status.textContent = "GPS 대기 중";
  }
}

function updateGpsNavInfo(lat, lng) {
  const destEl = document.getElementById("gps-dest");
  const distEl = document.getElementById("gps-distance");
  const speedEl = document.getElementById("gps-speed");
  const dest = getNavDestination();

  if (!dest) {
    if (destEl) destEl.textContent = "목적지: —";
    if (distEl) distEl.textContent = "—";
    return;
  }

  const km = haversineKm(lat, lng, dest.stop.lat, dest.stop.lng);
  if (destEl) destEl.textContent = `목적지: ${dest.stop.name}`;

  let eta = "";
  const speedMs = gpsState.position?.speed;
  if (speedMs && speedMs > 0.5) {
    const speedKmh = speedMs * 3.6;
    const minutes = (km / speedKmh) * 60;
    if (minutes < 999) eta = ` · 약 ${formatDriveTime(minutes)}`;
  }

  if (distEl) distEl.textContent = `남은 거리 ${formatDistanceKm(km)}${eta}`;

  if (speedEl) {
    speedEl.textContent =
      speedMs && speedMs > 0.3
        ? `속도: ${Math.round(speedMs * 3.6)} km/h`
        : "속도: —";
  }

  checkArrival(km, dest);
}

function checkArrival(km, dest) {
  if (km > ARRIVAL_KM || gpsState.arrivedNotified === dest.index) return;

  gpsState.arrivedNotified = dest.index;
  const status = document.getElementById("gps-status");
  if (status) status.textContent = `✓ ${dest.stop.name} 도착 근처!`;

  if (dest.index < navState.route.length - 1 && navState.activeLeg < navState.route.length - 2) {
    window.setTimeout(() => {
      if (driveState.active) startDriveMode(dest.index);
      else openNavLeg(dest.index);
      gpsState.arrivedNotified = -1;
    }, 2500);
  }
}

function onGpsPosition(pos) {
  const { latitude: lat, longitude: lng, accuracy, heading, speed } = pos.coords;
  gpsState.position = { lat, lng, accuracy, heading, speed };

  const map = navState.map;
  if (!map) return;

  ensureGpsLayers(map);
  updateGpsAccuracyCircle(map, lng, lat, accuracy);

  if (!gpsState.marker) {
    gpsState.marker = new mapboxgl.Marker({
      element: createUserLocationMarker(),
      anchor: "center",
    })
      .setLngLat([lng, lat])
      .addTo(map);
  } else {
    gpsState.marker.setLngLat([lng, lat]);
  }

  if (driveState.active) {
    updateDriveCamera(map, lng, lat, heading);
    updateDriveModeUI(lat, lng);
  } else if (gpsState.follow) {
    const opts = {
      center: [lng, lat],
      duration: 900,
      zoom: Math.max(map.getZoom(), 13),
    };
    if (heading != null && !Number.isNaN(heading) && heading >= 0) {
      opts.bearing = heading;
      opts.zoom = Math.max(map.getZoom(), 14);
    }
    map.easeTo(opts);
  }

  updateGpsUI();
  updateGpsNavInfo(lat, lng);
}

function onGpsError(err) {
  const messages = {
    1: "위치 권한이 거부되었습니다. 브라우저 설정에서 위치를 허용해 주세요.",
    2: "위치를 가져올 수 없습니다.",
    3: "위치 요청 시간이 초과되었습니다.",
  };
  showMapError(messages[err.code] || err.message);
  stopGpsTracking();
}

function startGpsTracking() {
  if (!navigator.geolocation) {
    showMapError("이 브라우저는 GPS(위치)를 지원하지 않습니다.");
    return;
  }

  if (gpsState.active) return;

  gpsState.active = true;
  gpsState.arrivedNotified = -1;
  updateGpsUI();

  gpsState.watchId = navigator.geolocation.watchPosition(onGpsPosition, onGpsError, {
    enableHighAccuracy: true,
    maximumAge: 3000,
    timeout: 20000,
  });

  navigator.geolocation.getCurrentPosition(onGpsPosition, onGpsError, {
    enableHighAccuracy: true,
    timeout: 15000,
  });
}

function stopGpsTracking() {
  stopDriveMode();

  if (gpsState.watchId != null) {
    navigator.geolocation.clearWatch(gpsState.watchId);
    gpsState.watchId = null;
  }
  gpsState.active = false;
  gpsState.position = null;
  gpsState.marker?.remove();
  gpsState.marker = null;

  const map = navState.map;
  if (map?.getSource("gps-accuracy")) {
    map.getSource("gps-accuracy").setData({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [[]] },
    });
  }

  updateGpsUI();
  document.getElementById("gps-dest").textContent = "목적지: —";
  document.getElementById("gps-distance").textContent = "—";
  document.getElementById("gps-speed").textContent = "속도: —";
}

function stepIcon(step) {
  const t = `${step?.maneuverType || ""} ${step?.modifier || ""} ${step?.instruction || ""}`.toLowerCase();
  if (t.includes("uturn") || t.includes("u-turn")) return "↩";
  if (t.includes("right") || t.includes("우회전")) return "↱";
  if (t.includes("left") || t.includes("좌회전")) return "↰";
  if (t.includes("roundabout") || t.includes("로터리")) return "⟳";
  if (t.includes("arrive") || t.includes("도착")) return "◎";
  return "↑";
}

function findCurrentStepIndex(steps, lng, lat) {
  if (!steps.length) return 0;

  let passed = 0;
  for (let i = 0; i < steps.length; i += 1) {
    const loc = steps[i].location;
    if (!loc) continue;
    const d = haversineKm(lat, lng, loc[1], loc[0]);
    if (d < 0.08) passed = Math.min(i + 1, steps.length - 1);
  }
  return passed;
}

function getTripRemaining(lat, lng) {
  const route = navState.route;
  const dest = getNavDestination();
  if (!dest) return { km: 0, minutes: 0 };

  let km = haversineKm(lat, lng, dest.stop.lat, dest.stop.lng);
  let minutes = 0;

  const currentLeg = route[navState.activeLeg + 1]?.leg;
  if (currentLeg?.roadKm > 0) {
    const legKm = km;
    minutes += (legKm / currentLeg.roadKm) * currentLeg.driveMinutes;
  }

  for (let i = navState.activeLeg + 2; i < route.length; i += 1) {
    if (route[i].leg) {
      km += route[i].leg.roadKm;
      minutes += route[i].leg.driveMinutes;
    }
  }

  const speedMs = gpsState.position?.speed;
  if (speedMs && speedMs > 0.5 && minutes === 0) {
    minutes = (km / (speedMs * 3.6)) * 60;
  }

  return { km, minutes };
}

function formatArrivalTime(minutesFromNow) {
  const d = new Date(Date.now() + minutesFromNow * 60000);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ap = h < 12 ? "오전" : "오후";
  const h12 = h % 12 || 12;
  return `${ap} ${h12}:${m}`;
}

function updateDriveCamera(map, lng, lat, heading) {
  const opts = {
    center: [lng, lat],
    pitch: 55,
    zoom: 16,
    duration: 800,
  };
  if (heading != null && !Number.isNaN(heading) && heading >= 0) {
    opts.bearing = heading;
  }
  map.easeTo(opts);
}

function updateDriveModeUI(lat, lng) {
  const to = navState.route[navState.activeLeg + 1];
  const leg = to?.leg;
  const steps = leg?.steps || [];

  driveState.currentStepIndex = findCurrentStepIndex(steps, lng, lat);
  const current = steps[driveState.currentStepIndex] || null;
  const next = steps[driveState.currentStepIndex + 1] || null;

  const iconEl = document.getElementById("drive-icon");
  const mainEl = document.getElementById("drive-instruction");
  const roadEl = document.getElementById("drive-road");
  const nextEl = document.getElementById("drive-next");
  const destLabel = document.getElementById("drive-dest-label");

  if (iconEl) iconEl.textContent = stepIcon(current);
  if (mainEl) {
    mainEl.textContent = current?.instruction || `${to?.name || "목적지"}까지 직진`;
  }
  if (roadEl) {
    roadEl.textContent = current?.name || to?.name || "";
  }
  if (nextEl) {
    nextEl.textContent = next
      ? `다음 · ${stepIcon(next)} ${next.instruction}`
      : `도착 · ${to?.name || ""}`;
  }
  if (destLabel) destLabel.textContent = to?.name || "목적지";

  const rem = getTripRemaining(lat, lng);
  const etaEl = document.getElementById("drive-eta");
  const distEl = document.getElementById("drive-dist");
  const arriveEl = document.getElementById("drive-arrive");

  if (etaEl) etaEl.textContent = formatDriveTime(rem.minutes);
  if (distEl) distEl.textContent = formatKm(rem.km);
  if (arriveEl) arriveEl.textContent = formatArrivalTime(rem.minutes);
}

function startDriveMode(legIndex) {
  if (legIndex != null && legIndex >= 0) {
    navState.activeLeg = legIndex;
    highlightActiveLegOnMap(legIndex);
  }

  driveState.active = true;
  gpsState.follow = true;

  const followCb = document.getElementById("gps-follow");
  if (followCb) followCb.checked = true;

  window.closeRouteMenu?.();
  document.querySelector(".layout")?.classList.add("layout--drive");
  document.getElementById("drive-mode")?.classList.add("active");
  document.getElementById("gps-panel")?.classList.add("hidden");
  document.getElementById("nav-panel")?.classList.add("hidden");

  const dest = getNavDestination();
  if (dest) {
    document.getElementById("drive-dest-label").textContent = dest.stop.name;
  }

  if (!gpsState.active) startGpsTracking();
  else if (gpsState.position) {
    const { lat, lng, heading } = gpsState.position;
    updateDriveCamera(navState.map, lng, lat, heading);
    updateDriveModeUI(lat, lng);
  } else {
    updateDriveModeUI(
      navState.route[navState.activeLeg]?.lat || 0,
      navState.route[navState.activeLeg]?.lng || 0
    );
  }
}

function stopDriveMode() {
  if (!driveState.active) return;

  driveState.active = false;
  document.querySelector(".layout")?.classList.remove("layout--drive");
  document.getElementById("drive-mode")?.classList.remove("active");
  document.getElementById("gps-panel")?.classList.remove("hidden");

  const map = navState.map;
  if (map) {
    map.easeTo({ pitch: 0, bearing: 0, duration: 600 });
  }
}

function setupGpsControls() {
  document.getElementById("gps-toggle")?.addEventListener("click", () => {
    if (gpsState.active) stopGpsTracking();
    else startGpsTracking();
  });

  document.getElementById("gps-start-drive")?.addEventListener("click", () => {
    startDriveMode(navState.activeLeg);
  });

  document.getElementById("drive-exit")?.addEventListener("click", () => {
    stopGpsTracking();
  });

  document.getElementById("drive-recenter")?.addEventListener("click", () => {
    if (!gpsState.position || !navState.map) return;
    const { lat, lng, heading } = gpsState.position;
    updateDriveCamera(navState.map, lng, lat, heading);
  });

  document.getElementById("gps-follow")?.addEventListener("change", (e) => {
    gpsState.follow = e.target.checked;
    if (gpsState.follow && gpsState.position) {
      const { lat, lng, heading } = gpsState.position;
      if (driveState.active) updateDriveCamera(navState.map, lng, lat, heading);
      else navState.map?.easeTo({ center: [lng, lat], zoom: 14, duration: 600 });
    }
  });
}

function drawDrivingRoute(map, directions) {
  const geometry = directions?.routes?.[0]?.geometry;
  if (!geometry) return;

  const routeFeature = { type: "Feature", geometry, properties: {} };

  if (map.getSource("driving-route")) {
    map.getSource("driving-route").setData(routeFeature);
    return;
  }

  map.addSource("driving-route", { type: "geojson", data: routeFeature });
  map.addSource("active-leg", {
    type: "geojson",
    data: { type: "Feature", geometry: { type: "LineString", coordinates: [] } },
  });

  map.addLayer({
    id: "driving-route-casing",
    type: "line",
    source: "driving-route",
    paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.95 },
  });

  map.addLayer({
    id: "driving-route-line",
    type: "line",
    source: "driving-route",
    paint: { "line-color": "#2563eb", "line-width": 5, "line-opacity": 1 },
  });

  map.addLayer({
    id: "active-leg-line",
    type: "line",
    source: "active-leg",
    paint: { "line-color": "#fbbf24", "line-width": 7, "line-opacity": 1 },
  });
}

function drawEstimateLines(map, route) {
  const features = [];
  for (let i = 1; i < route.length; i += 1) {
    const prev = route[i - 1];
    const curr = route[i];
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [prev.lng, prev.lat],
          [curr.lng, curr.lat],
        ],
      },
      properties: { day: curr.day, color: DAY_COLORS[curr.day] || "#64748b" },
    });
  }

  const collection = { type: "FeatureCollection", features };
  if (map.getSource("estimate-lines")) {
    map.getSource("estimate-lines").setData(collection);
    return;
  }

  map.addSource("estimate-lines", { type: "geojson", data: collection });
  map.addLayer({
    id: "estimate-lines",
    type: "line",
    source: "estimate-lines",
    paint: {
      "line-color": ["get", "color"],
      "line-width": 4,
      "line-opacity": 0.5,
      "line-dasharray": [2, 2],
    },
  });
}

function removeEstimateLines(map) {
  if (map.getLayer("estimate-lines")) map.removeLayer("estimate-lines");
  if (map.getSource("estimate-lines")) map.removeSource("estimate-lines");
}

function initMap(token, route) {
  mapboxgl.accessToken = token;

  const map = new mapboxgl.Map({
    container: "map",
    style: "mapbox://styles/mapbox/streets-v12",
    center: [route[0].lng, route[0].lat],
    zoom: 5.2,
  });

  map.addControl(new mapboxgl.NavigationControl(), "top-right");
  navState.map = map;
  navState.route = route;

  map.on("error", (e) => {
    const msg = e?.error?.message || "지도 타일을 불러오지 못했습니다.";
    showMapError(`${msg} — Mapbox 토큰·URL 제한을 확인해 주세요.`);
  });

  map.on("load", () => {
    map.resize();
    drawEstimateLines(map, route);

    route.forEach((stop, index) => {
      const el = createMarkerElement(index, stop.day);
      const popup = new mapboxgl.Popup({
        offset: 32,
        closeButton: true,
        className: "route-popup-wrap",
        maxWidth: "300px",
      }).setHTML(createPopupHTML(stop));

      const marker = new mapboxgl.Marker({ element: el })
        .setLngLat([stop.lng, stop.lat])
        .setPopup(popup)
        .addTo(map);

      el.addEventListener("click", () => {
        document.querySelectorAll(".route-marker").forEach((m) => m.classList.remove("is-active"));
        el.classList.add("is-active");
      });

      navState.markersByIndex[index] = marker;
    });

    buildSidebar(route, map);

    const dest = getNavDestination();
    if (dest) {
      document.getElementById("gps-dest").textContent = `목적지: ${dest.stop.name}`;
    }

    const bounds = new mapboxgl.LngLatBounds();
    route.forEach((stop) => bounds.extend([stop.lng, stop.lat]));
    map.fitBounds(bounds, { padding: 80, maxZoom: 7, duration: 0 });
  });

  return map;
}

async function loadRealDirections(map, rawRoute, token) {
  setRouteLoading(true, "실제 도로 경로 계산 중… (Mapbox)");

  try {
    const directions = await fetchDrivingDirections(rawRoute, token);
    const errEl = document.getElementById("map-error");
    errEl?.classList.remove("visible");
    if (errEl) errEl.textContent = "";
    navState.directions = directions;

    const route = applyDirectionsToRoute(rawRoute, directions);
    navState.route = route;

    updateTripSummary(route, false);
    refreshPopups(route);
    buildSidebar(route, map);

    if (map.isStyleLoaded()) {
      drawDrivingRoute(map, directions);
      removeEstimateLines(map);
    } else {
      map.once("load", () => {
        drawDrivingRoute(map, directions);
        removeEstimateLines(map);
      });
    }

    const bounds = new mapboxgl.LngLatBounds();
    directions.routes[0].geometry.coordinates.forEach((c) => bounds.extend(c));
    map.fitBounds(bounds, { padding: 80, maxZoom: 7, duration: 800 });

    showRouteSuccess();

    try {
      await saveOfflinePackage(rawRoute);
    } catch (e) {
      console.warn("auto offline save", e);
    }
  } catch (err) {
    console.warn(err);
    const cached = await OfflineStore.load().catch(() => null);
    if (cached?.directions) {
      await applyOfflinePackage(map, cached);
    } else {
      showMapError(
        `실제 도로 경로를 가져오지 못했습니다: ${err.message}. 직선 추정값을 표시합니다.`
      );
      updateTripSummary(navState.route, true);
    }
  } finally {
    setRouteLoading(false);
  }
}

function showTokenBanner(onSubmit) {
  const banner = document.getElementById("token-banner");
  const input = document.getElementById("token-input");
  const btn = document.getElementById("token-submit");
  const desc = document.getElementById("token-banner-desc");

  if (desc && isNetlifyHost()) {
    desc.innerHTML = `
      Netlify에 <strong>MAPBOX_TOKEN</strong>이 없습니다.<br>
      Site configuration → Environment variables → 추가 후 <strong>Redeploy</strong> 하세요.<br>
      또는 아래에 토큰을 직접 붙여 넣어도 됩니다.
    `;
  }

  banner.classList.remove("hidden");
  if (btn.dataset.bound) return;
  btn.dataset.bound = "1";
  btn.addEventListener("click", () => {
    const token = input.value.trim();
    if (!token.startsWith("pk.")) {
      alert("유효한 Mapbox public token(pk.로 시작)을 입력해 주세요.");
      return;
    }
    saveToken(token);
    hideTokenBanner();
    onSubmit(token);
  });
}

async function loadRawRoute() {
  if (!navigator.onLine) {
    const pack = await OfflineStore.load();
    if (pack?.rawRoute) return { rawRoute: pack.rawRoute, offlinePack: pack };
    throw new Error("오프라인이며 저장된 패키지가 없습니다. 와이파이에서 한 번 열고 '오프라인용 저장'을 눌러 주세요.");
  }

  const res = await fetch("./data/route.json");
  const { route: rawRoute } = await res.json();
  return { rawRoute, offlinePack: null };
}

async function main() {
  registerServiceWorker();
  setupMobileUI();
  setupInstallHint();
  setupNavControls();
  setupGpsControls();

  let rawRoute;
  let offlinePack = null;

  try {
    const loaded = await loadRawRoute();
    rawRoute = loaded.rawRoute;
    offlinePack = loaded.offlinePack;
  } catch (err) {
    showMapError(err.message);
    return;
  }

  setupOfflineControls(rawRoute);

  const routeEst = enrichRouteWithEstimates(rawRoute);
  updateTripSummary(routeEst, true);

  if (!navigator.onLine) {
    setOfflineBanner("오프라인 모드", true);
  }

  const start = async (token) => {
    const map = initMap(token, routeEst);
    map.once("load", async () => {
      if (offlinePack) {
        await applyOfflinePackage(map, offlinePack);
      } else {
        await loadRealDirections(map, rawRoute, token);
      }
    });
  };

  const token = getToken();
  if (token) saveToken(token);

  if (token) {
    hideTokenBanner();
    await start(token);
  } else {
    showTokenBanner(start);
  }
}

main();
