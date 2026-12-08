/* Published article locations are the source of truth; no separate marker list. */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const status = (id, message) => { $(id).textContent = message; };
  if (!window.L) {
    status('places-status', 'Не удалось загрузить карту. Проверьте подключение и обновите страницу.');
    return;
  }
  const map = L.map('map', { scrollWheelZoom: false }).setView([56.468, 84.95], 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | <a href="https://www.openstreetmap.org/fixthemap">Исправить карту</a>',
  }).addTo(map);
  const places = L.featureGroup().addTo(map);
  map.on('resize', () => map.closePopup());
  let position = null, userMarker = null, accuracyCircle = null, watch = null;
  let destination = null, routeLayer = null, routeRequest = null, routeVersion = 0;
  let routeTimer = null, lastRequestAt = 0, routeStart = null, locatePending = false;
  let loading = false;

  function validCoordinates(lat, lon) {
    return typeof lat === 'number' && typeof lon === 'number' &&
      Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  }
  async function fetchWithTimeout(url, type = 'json') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response[type]();
    } finally { clearTimeout(timer); }
  }
  async function staticArticles() {
    const catalogUrl = new URL('./articlepage.html', location.href);
    const html = await fetchWithTimeout(catalogUrl, 'text');
    const catalog = new DOMParser().parseFromString(html, 'text/html');
    const urls = [...new Set([...catalog.querySelectorAll('a.article-link[href]')]
      .map((a) => new URL(a.getAttribute('href'), catalogUrl))
      .filter((url) => url.origin === location.origin && url.pathname.includes('/articles/'))
      .map(String))];
    const results = await Promise.allSettled(urls.map(async (url) => {
      const page = new DOMParser().parseFromString(await fetchWithTimeout(url, 'text'), 'text/html');
      const coords = page.querySelector('meta[name="geo.position"]')?.content?.split(';');
      return {
        title: page.querySelector('h1')?.textContent?.trim() || 'Статья', link: url,
        latitude: coords?.[0]?.trim() ? Number(coords[0]) : null,
        longitude: coords?.[1]?.trim() ? Number(coords[1]) : null,
      };
    }));
    return { articles: results.filter((r) => r.status === 'fulfilled').map((r) => r.value),
      failed: results.filter((r) => r.status === 'rejected').length };
  }
  function addPlace(article) {
    const container = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = article.title;
    const link = document.createElement('a');
    link.textContent = 'Читать статью →';
    // Only same-origin HTTP(S) article links can enter a popup.
    const url = new URL(article.link);
    link.href = url.href;
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = 'Маршрут сюда';
    button.className = 'map-button';
    button.addEventListener('click', () => {
      clearRoute(false);
      destination = { ...article, key: url.href };
      $('clear-route').disabled = false;
      if (position) scheduleRoute();
      else locate();
    });
    container.className = 'place-popup';
    container.append(title, link, button);
    const tooltip = document.createElement('span'); tooltip.textContent = article.title;
    L.marker([article.latitude, article.longitude], { title: article.title,
      icon: L.divIcon({ className: 'article-map-pin', html: '<span></span>', iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -30] }) })
      .bindPopup(container, { maxWidth: 250, autoPanPadding: [16, 16], keepInView: true }).bindTooltip(tooltip).addTo(places);
  }
  async function loadPlaces() {
    if (loading) return;
    loading = true; $('refresh-places').disabled = true;
    status('places-status', 'Загружаем места из опубликованных статей…');
    const results = await Promise.allSettled([
      staticArticles(), fetchWithTimeout(`${window.APP_CONFIG?.API_BASE || '/api'}/articles/public`),
    ]);
    const articles = [], warnings = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && Array.isArray(result.value.articles)) {
        articles.push(...result.value.articles);
        if (result.value.failed) warnings.push('Часть статей не загрузилась.');
      } else warnings.push(index ? 'Публикации пользователей недоступны.' : 'Каталог статей недоступен.');
    });
    places.clearLayers();
    const available = articles.filter((a) => validCoordinates(a.latitude, a.longitude)).flatMap((a) => {
      try {
        const url = new URL(a.link || `./article-view.html?slug=${encodeURIComponent(a.slug)}`, location.href);
        return url.origin === location.origin && /^https?:$/.test(url.protocol) ? [{ ...a, link: url.href }] : [];
      } catch { return []; }
    });
    available.forEach(addPlace);
    if (destination) {
      const updated = available.find((a) => a.link === destination.key);
      if (!updated) clearRoute();
      else if (updated.latitude !== destination.latitude || updated.longitude !== destination.longitude || updated.title !== destination.title) {
        destination = { ...updated, key: updated.link };
        if (position) scheduleRoute();
      }
    }
    const missing = articles.length - available.length;
    status('places-status', `Мест на карте: ${places.getLayers().length}. ${missing ? `Статей без координат: ${missing}. ` : ''}${warnings.join(' ')}`);
    loading = false; $('refresh-places').disabled = false;
  }
  function locate() {
    if (!window.isSecureContext || !navigator.geolocation) {
      status('location-status', 'Для геолокации откройте сайт через HTTPS или localhost.'); return;
    }
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    locatePending = true; $('locate-user').disabled = true;
    status('location-status', 'Определяем ваше местоположение…');
    watch = navigator.geolocation.watchPosition((result) => {
      const { latitude, longitude, accuracy } = result.coords;
      if (!validCoordinates(latitude, longitude)) return;
      position = L.latLng(latitude, longitude);
      if (!userMarker) {
        userMarker = L.circleMarker(position, { radius: 8, color: '#fff', weight: 3, fillColor: '#1976d2', fillOpacity: 1 }).addTo(map).bindTooltip('Вы здесь');
        accuracyCircle = L.circle(position, { radius: accuracy, color: '#1976d2', weight: 1, fillOpacity: 0.08 }).addTo(map);
      } else { userMarker.setLatLng(position); accuracyCircle.setLatLng(position).setRadius(accuracy); }
      status('location-status', `Вы на карте. Точность: около ${Math.round(accuracy)} м.`);
      if (locatePending) map.setView(position, 15, { animate: false });
      locatePending = false; $('locate-user').disabled = false;
      if (destination && (!routeStart || position.distanceTo(routeStart) > 50)) scheduleRoute();
    }, (error) => {
      $('locate-user').disabled = false; locatePending = false;
      status('location-status', ({ 1: 'Доступ к местоположению запрещён. Разрешите его в настройках браузера и нажмите «Где я?».',
        2: 'Местоположение недоступно. Попробуйте ещё раз.', 3: 'Не удалось определить местоположение вовремя. Попробуйте ещё раз.' })[error.code] || 'Ошибка геолокации.');
      if (error.code === 1) {
        navigator.geolocation.clearWatch(watch); watch = null; position = null;
        if (userMarker) map.removeLayer(userMarker);
        if (accuracyCircle) map.removeLayer(accuracyCircle);
        userMarker = accuracyCircle = null; clearRoute();
      }
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  }
  function clearRoute(resetDestination = true) {
    routeVersion++; routeRequest?.abort(); clearTimeout(routeTimer);
    if (routeLayer) map.removeLayer(routeLayer);
    routeLayer = null; routeStart = null;
    if (resetDestination) destination = null;
    $('clear-route').disabled = !destination;
    status('route-status', 'Выберите место на карте и нажмите «Маршрут сюда».');
  }
  function scheduleRoute() {
    clearRoute(false);
    status('route-status', 'Строим маршрут…');
    const version = routeVersion;
    // Respect the public routing service limit of one request per second.
    routeTimer = setTimeout(() => buildRoute(version), Math.max(0, 1100 - (Date.now() - lastRequestAt)));
  }
  async function buildRoute(version) {
    if (!destination || !position || version !== routeVersion) return;
    const target = destination, start = position, mode = $('route-mode').value;
    const defaults = { foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot', car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving' };
    const endpoint = window.APP_CONFIG?.ROUTING_ENDPOINTS?.[mode] || defaults[mode];
    const controller = new AbortController(); routeRequest = controller;
    const timeout = setTimeout(() => controller.abort(), 20000);
    lastRequestAt = Date.now(); routeStart = start;
    try {
      const response = await fetch(`${endpoint}/${start.lng},${start.lat};${target.longitude},${target.latitude}?overview=full&geometries=geojson&alternatives=false`, { signal: controller.signal });
      if (!response.ok) throw new Error('Сервис маршрутов недоступен. Попробуйте ещё раз.');
      const data = await response.json();
      if (version !== routeVersion) return;
      const route = data.routes?.[0];
      if (data.code !== 'Ok' || !route || route.geometry?.type !== 'LineString' || !route.geometry.coordinates?.length) throw new Error('Не удалось найти маршрут по дорогам до этого места.');
      routeLayer = L.geoJSON(route.geometry, { style: { color: '#019934', weight: 6, opacity: 0.85 } }).addTo(map);
      map.fitBounds(routeLayer.getBounds().extend(start).extend([target.latitude, target.longitude]), { padding: [35, 35], animate: false });
      const distance = route.distance < 1000 ? `${Math.round(route.distance)} м` : `${(route.distance / 1000).toFixed(1)} км`;
      const minutes = Math.max(1, Math.round(route.duration / 60));
      status('route-status', `${mode === 'foot' ? 'Пешком' : 'На машине'} до «${target.title}»: ${distance}, примерно ${minutes} мин. ${mode === 'car' ? 'Без учёта пробок.' : ''}`);
    } catch (error) {
      if (version !== routeVersion) return;
      routeStart = null;
      status('route-status', error.name === 'AbortError' ? 'Сервис маршрутов не ответил вовремя. Нажмите «Повторить маршрут».' : `${error.message} Нажмите «Повторить маршрут».`);
    } finally { clearTimeout(timeout); }
  }
  $('show-places').addEventListener('click', () => {
    if (places.getLayers().length) map.fitBounds(places.getBounds(), { padding: [40, 40], maxZoom: 15, animate: false });
    else map.setView([56.468, 84.95], 14);
  });
  $('locate-user').addEventListener('click', locate);
  $('refresh-places').addEventListener('click', loadPlaces);
  $('clear-route').addEventListener('click', () => clearRoute());
  $('retry-route').addEventListener('click', () => {
    if (destination) { if (position) scheduleRoute(); else locate(); }
    else status('route-status', 'Сначала выберите место на карте.');
  });
  $('route-mode').addEventListener('change', () => { if (destination && position) scheduleRoute(); });
  window.addEventListener('pagehide', () => { if (watch !== null) navigator.geolocation.clearWatch(watch); clearRoute(); });
  window.addEventListener('focus', loadPlaces);
  loadPlaces();
});
