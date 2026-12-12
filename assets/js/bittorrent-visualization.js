(function () {
  const canvas = document.getElementById('bittorrent-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const BLOCKS_PER_PIECE = 125;
  const SIMULATED_PIECE_SIZE_BYTES = 262144;
  const BYTES_PER_TRANSFER = SIMULATED_PIECE_SIZE_BYTES / BLOCKS_PER_PIECE;
  const HUE_SLOTS = 20;
  const INITIAL_PEERS = 8;
  const INITIAL_SEEDS = 2;
  const MAX_UNCHOKED_PEERS = 4;
  const PEER_CIRCLE_RADIUS = 25;
  const RECENT_TIMES_MAX_AGE_MS = 12000;
  const SPEED_WINDOW_MS = 4000;
  const TOOLTIP_BUTTON_SIZE = 22;
  const TOOLTIP_HIDE_DELAY_MS = 450;
  const TOOLTIP_LINE_HEIGHT = 16;
  const TOOLTIP_PADDING = 8;
  const TWO_PI = Math.PI * 2;

  const startEpoch = performance.now();
  const millis = () => performance.now() - startEpoch;
  const rand = (min, max) => min + Math.random() * (max - min);
  const lerp = (a, b, t) => a + (b - a) * t;
  const degToRad = (deg) => (deg * Math.PI) / 180;
  const hsbCss = (hue255, alpha = 1) => `hsla(${((hue255 / 255) * 360).toFixed(1)}, 100%, 50%, ${alpha})`;

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  let width = 600;
  let height = 600;
  let mouseX = -9999;
  let mouseY = -9999;

  function resizeCanvas() {
    const size = Math.min(window.innerWidth, window.innerHeight);
    const dpr = window.devicePixelRatio || 1;
    width = size;
    height = size;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function modelToScreen(cx, cy, angleDeg, radius) {
    const r = degToRad(angleDeg);
    return [cx + radius * Math.cos(r), cy + radius * Math.sin(r)];
  }

  function formatBytes(bytes) {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
    if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(2)} KB`;
    return `${Math.round(bytes)} B`;
  }

  function getCurrentSpeedBytesPerSec(timestamps, pieceSizeBytes) {
    const cutoff = millis() - SPEED_WINDOW_MS;
    let count = 0;
    for (let i = 0; i < timestamps.length; i++) {
      if (timestamps[i] >= cutoff) count++;
    }
    return (count * pieceSizeBytes) / (SPEED_WINDOW_MS / 1000);
  }

  function trimRecentTimes(timestamps) {
    const cutoff = millis() - RECENT_TIMES_MAX_AGE_MS;
    while (timestamps.length > 0 && timestamps[0] < cutoff) {
      timestamps.shift();
    }
  }

  class Piece {
    constructor(id, pieceHue) {
      this.id = id;
      this.pieceHue = pieceHue;
    }
  }

  class BlockTransfer {
    constructor() {
      this.big = rand(0, 4);
      this.startTime = millis();
      this.endTime = this.startTime + 5000;
    }
  }

  class Torrent {
    constructor(pieceCount) {
      this.pieces = [];
      for (let i = 0; i < pieceCount; i++) {
        this.pieces.push(new Piece(i, (255 / pieceCount) * i));
      }
    }
  }

  class Connection {
    constructor(from, to, piece) {
      this.from = from;
      this.to = to;
      this.piece = piece;
      this.blockTransfers = [];
      this.completedBlockTransfers = 0;
      this.lastDraw = millis();
      this.speed = Math.floor(rand(30, 500));
      this.stream = true;
    }

    createBlockTransfer() {
      this.blockTransfers.push(new BlockTransfer());
      this.lastDraw = millis();
    }

    drawBlockTransfers() {
      const now = millis();
      const color = hsbCss(this.piece.pieceHue, 1);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;

      for (let i = this.blockTransfers.length - 1; i >= 0; i--) {
        const transfer = this.blockTransfers[i];
        if (now > transfer.endTime) {
          this.blockTransfers.splice(i, 1);
          this.completedBlockTransfers++;
          this.to.recentDownloadTimes.push(now);
          this.from.recentUploadTimes.push(now);
        } else {
          const diff = (now - transfer.startTime) / (transfer.endTime - transfer.startTime);
          const xpos = lerp(this.from.cxpos, this.to.cxpos, diff);
          const ypos = lerp(this.from.cypos, this.to.cypos, diff);
          ctx.beginPath();
          ctx.arc(xpos, ypos, Math.max(1, transfer.big), 0, TWO_PI);
          ctx.fill();
        }
      }
    }

    updateBlockTransfers() {
      if (this.from.paused || this.to.paused) return;
      if (this.from.removing >= 1 || this.to.removing >= 1 || this.completedBlockTransfers > BLOCKS_PER_PIECE) {
        this.stream = false;
      } else if (this.lastDraw < millis() - this.speed) {
        this.createBlockTransfer();
      }
    }
  }

  const connections = [];
  const peers = [];
  const torrent = new Torrent(30);
  let isRotatePeers = -1;
  let nextHueSlot = 0;
  let showingTooltipForPeer = null;
  let tooltipBoxRect = null;
  let tooltipButtonRect = null;
  let tooltipHideAt = 0;

  class Peer {
    constructor() {
      const cx = width / 2;
      const cy = height / 2;
      this.sxpos = cx;
      this.sypos = cy;
      this.cxpos = cx;
      this.cypos = cy;
      this.chue = 5;
      this.shue = 0;
      this.ehue = 0;
      this.smovetime = millis();
      this.emovetime = this.smovetime + 1250;
      [this.expos, this.eypos] = modelToScreen(cx, cy, 3, 230);
      this.hueSlot = nextHueSlot++ % HUE_SLOTS;
      this.connectedPeers = [];
      this.havePieces = [];
      this.missingPieces = [];
      this.pendingPieceRequests = [];
      this.recentDownloadTimes = [];
      this.recentUploadTimes = [];
      this.piecesDownloaded = 0;
      this.piecesUploaded = 0;
      this.index = 0;
      this.lastcheck = millis();
      this.pwait = rand(1, 9) * 1000;
      this.paused = false;
      this.removing = 0;
      this.initMissingPieces();
    }

    initMissingPieces() {
      for (const piece of torrent.pieces) {
        if (!this.havePieces.includes(piece)) {
          this.missingPieces.push(piece);
        }
      }
    }

    drawSelf() {
      if (!Number.isFinite(this.cxpos) || !Number.isFinite(this.cypos)) return;
      const w = torrent.pieces.length - 1;
      const barH = 10;
      const cxR = Math.round(this.cxpos);
      const cyR = Math.round(this.cypos);
      const left = cxR - Math.floor(w / 2);
      const top = cyR - 5;

      ctx.fillStyle = hsbCss(this.chue, 133 / 255);
      ctx.beginPath();
      ctx.arc(cxR, cyR, PEER_CIRCLE_RADIUS, 0, TWO_PI);
      ctx.fill();

      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#fff';
      ctx.fillRect(left, top, w, barH);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(cxR, cyR, PEER_CIRCLE_RADIUS, 0, TWO_PI);
      ctx.clip();
      ctx.lineWidth = 1;
      for (const piece of this.havePieces) {
        ctx.strokeStyle = hsbCss(piece.pieceHue, 1);
        ctx.beginPath();
        ctx.moveTo(left + piece.id + 0.5, top);
        ctx.lineTo(left + piece.id + 0.5, top + barH);
        ctx.stroke();
      }
      ctx.restore();
    }

    findPeer() {
      for (const missingPiece of shuffle(this.missingPieces)) {
        for (const peer of peers) {
          if (
            peer.havePieces.includes(missingPiece) &&
            !(peer.removing > 0) &&
            !(this.removing > 0) &&
            !peer.connectedPeers.includes(this) &&
            peer.index !== this.index &&
            !this.pendingPieceRequests.includes(missingPiece)
          ) {
            this.requestPiece(peer, missingPiece);
          }
        }
      }
    }

    moveSelf() {
      const now = millis();
      if (now > this.emovetime) {
        this.chue = this.ehue;
        this.cxpos = this.expos;
        this.cypos = this.eypos;
      } else {
        const diff = (now - this.smovetime) / (this.emovetime - this.smovetime);
        this.cxpos = lerp(this.sxpos, this.expos, diff);
        this.cypos = lerp(this.sypos, this.eypos, diff);
        this.chue = lerp(this.shue, this.ehue, diff);
      }
    }

    reConfigure(i) {
      const k = peers.length === 0 ? 1 : peers.length;
      this.index = i;
      const angle = (360 / k) * i + isRotatePeers;
      const cx = width / 2;
      const cy = height / 2;
      this.sxpos = this.cxpos;
      this.sypos = this.cypos;
      [this.expos, this.eypos] = modelToScreen(cx, cy, angle, Math.min(180, Math.min(width, height) * 0.35));
      this.smovetime = millis();
      this.emovetime = this.smovetime + 3000;
      this.shue = this.chue;
      this.ehue = (255 * this.hueSlot) / HUE_SLOTS;
    }

    requestPiece(peer, missingPiece) {
      if (this.paused || peer.paused || peer.connectedPeers.length >= MAX_UNCHOKED_PEERS) return;
      const conn = new Connection(peer, this, missingPiece);
      peer.connectedPeers.push(this);
      this.pendingPieceRequests.push(missingPiece);
      connections.push(conn);
    }
  }

  function isPointInPeer(peer, x, y) {
    return Math.hypot(x - peer.cxpos, y - peer.cypos) <= PEER_CIRCLE_RADIUS;
  }

  function isPointInRect(mx, my, r) {
    return mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h;
  }

  function getPeerUnderMouse() {
    for (const peer of peers) {
      if (isPointInPeer(peer, mouseX, mouseY)) return peer;
    }
    return null;
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }

  function drawTooltip(peer) {
    trimRecentTimes(peer.recentDownloadTimes);
    trimRecentTimes(peer.recentUploadTimes);

    const downloadedBytes = peer.piecesDownloaded * SIMULATED_PIECE_SIZE_BYTES;
    const downSpeed = getCurrentSpeedBytesPerSec(peer.recentDownloadTimes, BYTES_PER_TRANSFER);
    const have = peer.havePieces.length;
    const isSeed = peer.missingPieces.length === 0;
    const total = torrent.pieces.length;
    const pct = total > 0 ? Math.round((100 * have) / total) : 0;
    const uploadedBytes = peer.piecesUploaded * SIMULATED_PIECE_SIZE_BYTES;
    const upSpeed = getCurrentSpeedBytesPerSec(peer.recentUploadTimes, BYTES_PER_TRANSFER);

    const lines = [
      '— Transfer —',
      `Down: ${formatBytes(downSpeed)}/s`,
      `Downloaded: ${formatBytes(downloadedBytes)}`,
      `Up: ${formatBytes(upSpeed)}/s`,
      `Uploaded: ${formatBytes(uploadedBytes)}`,
      '— Information —',
      `Pieces: ${have}/${total}`,
      `Progress: ${pct}%`,
      isSeed ? 'Type: Seed' : 'Type: Downloader',
    ];

    ctx.font = '12px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    let maxW = 0;
    for (const line of lines) {
      const w = ctx.measureText(line).width;
      if (w > maxW) maxW = w;
    }

    const buttonRowH = TOOLTIP_BUTTON_SIZE + TOOLTIP_PADDING;
    const boxH = lines.length * TOOLTIP_LINE_HEIGHT + TOOLTIP_PADDING * 2 + buttonRowH;
    const boxW = maxW + TOOLTIP_PADDING * 2;

    let tx = peer.cxpos + PEER_CIRCLE_RADIUS + 10;
    let ty = peer.cypos - boxH / 2;
    if (tx + boxW > width) tx = peer.cxpos - boxW - PEER_CIRCLE_RADIUS - 10;
    if (ty < 0) ty = 10;
    if (ty + boxH > height) ty = height - boxH - 10;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    roundRect(tx, ty, boxW, boxH, 4);

    ctx.fillStyle = '#fff';
    lines.forEach((line, i) => {
      ctx.fillText(line, tx + TOOLTIP_PADDING, ty + TOOLTIP_PADDING + i * TOOLTIP_LINE_HEIGHT);
    });

    const btnY = ty + boxH - TOOLTIP_PADDING - TOOLTIP_BUTTON_SIZE;
    const btnX = tx + TOOLTIP_PADDING;
    ctx.fillStyle = 'rgb(60, 60, 60)';
    roundRect(btnX, btnY, TOOLTIP_BUTTON_SIZE, TOOLTIP_BUTTON_SIZE, 4);

    ctx.fillStyle = '#fff';
    const bCx = btnX + TOOLTIP_BUTTON_SIZE / 2;
    const bCy = btnY + TOOLTIP_BUTTON_SIZE / 2;
    if (peer.paused) {
      const s = 6;
      ctx.beginPath();
      ctx.moveTo(bCx - s * 0.6, bCy - s);
      ctx.lineTo(bCx - s * 0.6, bCy + s);
      ctx.lineTo(bCx + s * 0.8, bCy);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(bCx - 6.5, bCy - 5, 4, 10);
      ctx.fillRect(bCx + 2.5, bCy - 5, 4, 10);
    }

    tooltipBoxRect = { x: tx, y: ty, w: boxW, h: boxH };
    tooltipButtonRect = { x: btnX, y: btnY, w: TOOLTIP_BUTTON_SIZE, h: TOOLTIP_BUTTON_SIZE };
  }

  function addPeer() {
    peers.push(new Peer());
  }

  function addSeed() {
    const peer = new Peer();
    peers.push(peer);
    peer.havePieces = torrent.pieces.slice();
    peer.missingPieces = [];
  }

  function disconnectPeer() {
    if (!peers.length) return;
    peers[Math.floor(Math.random() * peers.length)].removing = 1;
  }

  function updateMouse(e) {
    const rect = canvas.getBoundingClientRect();
    mouseX = e.clientX - rect.left;
    mouseY = e.clientY - rect.top;
  }

  canvas.addEventListener('mousemove', updateMouse);
  canvas.addEventListener('mouseleave', () => {
    mouseX = -9999;
    mouseY = -9999;
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    updateMouse(e);
    if (showingTooltipForPeer && tooltipButtonRect && isPointInRect(mouseX, mouseY, tooltipButtonRect)) {
      showingTooltipForPeer.paused = !showingTooltipForPeer.paused;
      return;
    }
    const clickedPeer = getPeerUnderMouse();
    if (clickedPeer) {
      clickedPeer.removing = 1;
    } else if (e.button === 2) {
      addSeed();
    } else {
      addPeer();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === '+' || e.key === '=') addPeer();
    if (e.key === 's') addSeed();
    if (e.key === '-') disconnectPeer();
  });

  window.addEventListener('resize', resizeCanvas);

  function frame() {
    ctx.clearRect(0, 0, width, height);

    if (isRotatePeers >= 0) {
      isRotatePeers = isRotatePeers < 360 ? isRotatePeers + 0.2 : isRotatePeers - 360;
    }

    for (let i = connections.length - 1; i >= 0; i--) {
      const conn = connections[i];
      conn.updateBlockTransfers();
      conn.drawBlockTransfers();

      if (!conn.blockTransfers.length && !conn.stream) {
        if (conn.to.removing >= 1) conn.to.removing++;
        if (conn.from.removing >= 1) conn.from.removing++;
        conn.to.piecesDownloaded += 1;
        conn.from.piecesUploaded += 1;

        const fromIdx = conn.from.connectedPeers.indexOf(conn.to);
        if (fromIdx !== -1) conn.from.connectedPeers.splice(fromIdx, 1);
        conn.to.havePieces.push(conn.piece);

        const missIdx = conn.to.missingPieces.indexOf(conn.piece);
        if (missIdx !== -1) conn.to.missingPieces.splice(missIdx, 1);

        const toIdx = conn.to.connectedPeers.indexOf(conn.from);
        if (toIdx !== -1) conn.to.connectedPeers.splice(toIdx, 1);

        connections.splice(i, 1);
      }
    }

    for (let i = peers.length - 1; i >= 0; i--) {
      const peer = peers[i];
      peer.moveSelf();
      peer.drawSelf();
      peer.reConfigure(i);
      if (peer.removing > 1) peers.splice(i, 1);
    }

    const now = millis();
    for (const peer of shuffle(peers)) {
      if (!peer.paused && peer.lastcheck < now - peer.pwait) {
        peer.findPeer();
        peer.lastcheck = now;
      }
    }

    const hoveredPeer = getPeerUnderMouse();
    if (hoveredPeer) {
      tooltipHideAt = 0;
      showingTooltipForPeer = hoveredPeer;
      drawTooltip(hoveredPeer);
    } else if (showingTooltipForPeer && tooltipBoxRect && isPointInRect(mouseX, mouseY, tooltipBoxRect)) {
      tooltipHideAt = 0;
      drawTooltip(showingTooltipForPeer);
    } else if (showingTooltipForPeer) {
      if (tooltipHideAt === 0) tooltipHideAt = now + TOOLTIP_HIDE_DELAY_MS;
      if (now >= tooltipHideAt) {
        showingTooltipForPeer = null;
        tooltipBoxRect = null;
        tooltipButtonRect = null;
        tooltipHideAt = 0;
      } else {
        drawTooltip(showingTooltipForPeer);
      }
    } else {
      tooltipHideAt = 0;
    }

    requestAnimationFrame(frame);
  }

  resizeCanvas();
  for (let i = 0; i < INITIAL_SEEDS; i++) addSeed();
  for (let i = 0; i < INITIAL_PEERS; i++) addPeer();
  requestAnimationFrame(frame);
})();
