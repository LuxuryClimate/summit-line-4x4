import { Peer, type DataConnection } from 'peerjs';
import type { TimeOfDayPreset } from '../types';
import type { RemotePosePacket } from '../vehicles/remoteVehicle';
import type { DrilledPinRecord, PlacedBeaconRecord, WorldSyncSnapshot } from '../world/roadblocks';

export const SQUAD_COLORS = [
  0xc84b18, // Sunset Trail Orange
  0x2563eb, // Cobalt Blue
  0x16a34a, // Pine Forest Green
  0xeab308, // Expedition Amber
  0xdc2626, // Canyon Crimson
  0x0891b2, // Glacier Cyan
];

export type RoomStatusState = 'solo' | 'connecting' | 'hosting' | 'joined' | 'error';

export interface WorldSyncPacket {
  type: 'world';
  timePreset: TimeOfDayPreset;
  cycleTimeSec: number;
}

export interface PingPacket {
  type: 'ping';
  peerId: string;
  name: string;
  x: number;
  y: number;
  z: number;
}

export interface ChatPacket {
  type: 'chat';
  peerId: string;
  name: string;
  text: string;
}

export interface WinchImpulsePacket {
  type: 'winch_impulse';
  fromId: string;
  targetId: string;
  ix: number;
  iy: number;
  iz: number;
  ax: number;
  ay: number;
  az: number;
}

export interface PeerLeftPacket {
  type: 'peer_left';
  peerId: string;
}

export interface WorldEventPacket {
  type: 'world_event';
  peerId: string;
  kind: 'clear_roadblock' | 'drill_pin' | 'place_beacon' | 'sync_snapshot';
  roadblockId?: string;
  pin?: DrilledPinRecord;
  beacon?: PlacedBeaconRecord;
  snapshot?: WorldSyncSnapshot;
}

export type NetPacket =
  | RemotePosePacket
  | WorldSyncPacket
  | PingPacket
  | ChatPacket
  | WinchImpulsePacket
  | PeerLeftPacket
  | WorldEventPacket;

export interface MultiplayerCallbacks {
  onStatusChange: (state: RoomStatusState, roomCode: string, detail: string, playerCount: number) => void;
  onRemotePose: (pkt: RemotePosePacket) => void;
  onPeerLeft: (peerId: string) => void;
  onWorldSync: (pkt: WorldSyncPacket) => void;
  onPing: (pkt: PingPacket) => void;
  onChat: (pkt: ChatPacket) => void;
  onWinchImpulse: (pkt: WinchImpulsePacket) => void;
  onWorldEvent: (pkt: WorldEventPacket) => void;
  getWorldSnapshotForJoiner: () => WorldSyncSnapshot;
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'summit4x4-v1-';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_ALPHABET[(Math.random() * ROOM_ALPHABET.length) | 0];
  }
  return code;
}

export function sanitizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

/**
 * Serverless WebRTC PeerJS co-op room manager.
 * Supports one-click Host Room (?room=XXXXXX), automatic Guest/Host seamless fallback,
 * 20Hz vehicle pose sync, world time sync, squad spotter pings, winch impulses, and chat.
 */
export class MultiplayerRoom {
  private peer: Peer | null = null;
  private isHost = false;
  private roomCode = '';
  private status: RoomStatusState = 'solo';
  private localPeerId = '';
  private callsign: string;
  private colorHex: number;

  // Host maintains map of guest connections; guest maintains 1 connection to host.
  private readonly connections = new Map<string, DataConnection>();
  private hostConn: DataConnection | null = null;

  private readonly cb: MultiplayerCallbacks;

  constructor(callbacks: MultiplayerCallbacks, initialCallsign?: string) {
    this.cb = callbacks;
    const savedName =
      typeof window !== 'undefined' ? window.localStorage.getItem('summit_callsign') : null;
    this.callsign = (initialCallsign || savedName || `Driver-${((Math.random() * 900) | 0) + 100}`).slice(
      0,
      16
    );
    this.colorHex = SQUAD_COLORS[0];
  }

  getCallsign(): string {
    return this.callsign;
  }

  setCallsign(name: string): void {
    const clean = name.trim().slice(0, 16) || 'Driver';
    this.callsign = clean;
    try {
      window.localStorage.setItem('summit_callsign', clean);
    } catch {
      // Ignore storage failures in private sessions
    }
  }

  getLocalColor(): number {
    return this.colorHex;
  }

  setLocalColor(hex: number): void {
    this.colorHex = hex;
  }

  getLocalPeerId(): string {
    return this.localPeerId;
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  getIsHost(): boolean {
    return this.isHost;
  }

  getStatus(): RoomStatusState {
    return this.status;
  }

  getPlayerCount(): number {
    if (this.status === 'solo' || this.status === 'error') return 1;
    if (this.isHost) return 1 + this.connections.size;
    return this.hostConn?.open ? 2 : 1; // Updated more accurately by RemotePlayerManager in main
  }

  getInviteUrl(): string {
    if (!this.roomCode) return window.location.href;
    const url = new URL(window.location.href);
    url.searchParams.set('room', this.roomCode);
    return url.toString();
  }

  hostRoom(preferredCode?: string): void {
    const code = sanitizeRoomCode(preferredCode || generateRoomCode());
    if (code.length < 4) return;

    this.disconnect(false);
    this.isHost = true;
    this.roomCode = code;
    this.colorHex = SQUAD_COLORS[0];
    this.setUrlRoom(code);
    this.emitStatus('connecting', `Opening room ${code}...`);

    const hostId = `${PEER_PREFIX}${code}`;
    const peer = new Peer(hostId, {
      config: { iceServers: ICE_SERVERS },
    });
    this.peer = peer;

    peer.on('open', (id) => {
      if (this.peer !== peer) return;
      this.localPeerId = id;
      this.emitStatus('hosting', `Room ${code} live — share invite link`);
    });

    peer.on('connection', (conn) => {
      if (this.peer !== peer) return;
      this.setupHostConnection(conn);
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      if (err.type === 'unavailable-id') {
        if (preferredCode) {
          // Room already hosted: join it automatically as guest
          this.joinRoom(code, false);
        } else {
          // Collision on random code: regenerate
          this.hostRoom(generateRoomCode());
        }
        return;
      }
      this.emitStatus('error', `Network notice (${err.type})`);
    });
  }

  joinRoom(rawCode: string, allowHostFallback = true): void {
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 4) {
      this.emitStatus('error', 'Enter a 4–8 char room code');
      return;
    }

    this.disconnect(false);
    this.isHost = false;
    this.roomCode = code;
    this.setUrlRoom(code);
    this.emitStatus('connecting', `Joining room ${code}...`);

    const peer = new Peer({
      config: { iceServers: ICE_SERVERS },
    });
    this.peer = peer;

    peer.on('open', (id) => {
      if (this.peer !== peer) return;
      this.localPeerId = id;
      let hash = 0;
      for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
      this.colorHex = SQUAD_COLORS[1 + (Math.abs(hash) % (SQUAD_COLORS.length - 1))];

      const hostId = `${PEER_PREFIX}${code}`;
      const conn = peer.connect(hostId, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        if (this.peer !== peer) return;
        this.emitStatus('joined', `Connected to ${code}`);
        this.sendChat(`${this.callsign} joined the convoy`);
      });

      conn.on('data', (data) => {
        if (this.peer !== peer) return;
        this.handleIncomingPacket(data as NetPacket);
      });

      conn.on('close', () => {
        if (this.peer !== peer) return;
        this.hostConn = null;
        this.emitStatus('error', `Host disconnected from ${code}`);
      });

      conn.on('error', () => {
        if (this.peer !== peer) return;
        this.emitStatus('error', `Connection error in ${code}`);
      });
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      if (err.type === 'peer-unavailable' && allowHostFallback) {
        this.hostRoom(code);
        return;
      }
      this.emitStatus('error', `Peer error (${err.type})`);
    });
  }

  disconnect(clearUrl = true): void {
    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // Ignore close errors
      }
      this.hostConn = null;
    }
    for (const c of this.connections.values()) {
      try {
        c.close();
      } catch {
        // Ignore
      }
    }
    this.connections.clear();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }

    this.isHost = false;
    this.localPeerId = '';
    if (clearUrl) {
      this.roomCode = '';
      this.setUrlRoom('');
    }
    this.emitStatus('solo', 'Offline Solo');
  }

  broadcastPose(pkt: Omit<RemotePosePacket, 'type' | 'peerId' | 'name' | 'colorHex'>): void {
    if (!this.localPeerId) return;
    const full: RemotePosePacket = {
      type: 'pose',
      ...pkt,
      peerId: this.localPeerId,
      name: this.callsign,
      colorHex: this.colorHex,
    };
    this.sendPacket(full);
  }

  broadcastWorld(timePreset: TimeOfDayPreset, cycleTimeSec: number): void {
    if (!this.isHost || !this.localPeerId) return;
    this.sendPacket({ type: 'world', timePreset, cycleTimeSec });
  }

  sendPing(x: number, y: number, z: number): void {
    if (!this.localPeerId) return;
    this.sendPacket({
      type: 'ping',
      peerId: this.localPeerId,
      name: this.callsign,
      x,
      y,
      z,
    });
  }

  sendChat(text: string): void {
    const clean = text.trim().slice(0, 140);
    if (!clean) return;
    const pkt: ChatPacket = {
      type: 'chat',
      peerId: this.localPeerId || 'local',
      name: this.callsign,
      text: clean,
    };
    this.cb.onChat(pkt);
    if (this.localPeerId) {
      this.sendPacket(pkt);
    }
  }

  sendWinchImpulse(
    targetId: string,
    ix: number,
    iy: number,
    iz: number,
    ax: number,
    ay: number,
    az: number
  ): void {
    if (!this.localPeerId) return;
    this.sendPacket({
      type: 'winch_impulse',
      fromId: this.localPeerId,
      targetId,
      ix,
      iy,
      iz,
      ax,
      ay,
      az,
    });
  }

  sendWorldEvent(
    ev: Omit<WorldEventPacket, 'type' | 'peerId'>
  ): void {
    if (!this.localPeerId) return;
    this.sendPacket({
      type: 'world_event',
      peerId: this.localPeerId,
      ...ev,
    });
  }

  private setupHostConnection(conn: DataConnection): void {
    conn.on('open', () => {
      this.connections.set(conn.peer, conn);
      this.emitStatus('hosting', `Room ${this.roomCode} (${1 + this.connections.size} drivers)`);
      this.sendPacket({
        type: 'chat',
        peerId: this.localPeerId,
        name: this.callsign,
        text: `${this.callsign} welcomes a driver to ${this.roomCode}`,
      });
      conn.send({
        type: 'world_event',
        peerId: this.localPeerId,
        kind: 'sync_snapshot',
        snapshot: this.cb.getWorldSnapshotForJoiner(),
      } satisfies WorldEventPacket);
    });

    conn.on('data', (raw) => {
      const pkt = raw as NetPacket;
      if (!pkt || typeof pkt !== 'object') return;
      // Relay to all other guests before processing locally
      for (const [peerId, other] of this.connections) {
        if (peerId !== conn.peer && other.open) {
          other.send(pkt);
        }
      }
      this.handleIncomingPacket(pkt);
    });

    const cleanup = () => {
      if (this.connections.delete(conn.peer)) {
        this.cb.onPeerLeft(conn.peer);
        this.sendPacket({ type: 'peer_left', peerId: conn.peer });
        if (this.status === 'hosting') {
          this.emitStatus('hosting', `Room ${this.roomCode} (${1 + this.connections.size} drivers)`);
        }
      }
    };

    conn.on('close', cleanup);
    conn.on('error', cleanup);
  }

  private handleIncomingPacket(pkt: NetPacket): void {
    if (!pkt || typeof pkt !== 'object') return;
    switch (pkt.type) {
      case 'pose':
        if (pkt.peerId !== this.localPeerId) {
          this.cb.onRemotePose(pkt);
        }
        break;
      case 'peer_left':
        this.cb.onPeerLeft(pkt.peerId);
        break;
      case 'world':
        if (!this.isHost) {
          this.cb.onWorldSync(pkt);
        }
        break;
      case 'ping':
        if (pkt.peerId !== this.localPeerId) {
          this.cb.onPing(pkt);
        }
        break;
      case 'chat':
        if (pkt.peerId !== this.localPeerId) {
          this.cb.onChat(pkt);
        }
        break;
      case 'winch_impulse':
        if (pkt.targetId === this.localPeerId) {
          this.cb.onWinchImpulse(pkt);
        }
        break;
      case 'world_event':
        if (pkt.peerId !== this.localPeerId || pkt.kind === 'sync_snapshot') {
          this.cb.onWorldEvent(pkt);
        }
        break;
    }
  }

  private sendPacket(pkt: NetPacket): void {
    if (this.isHost) {
      for (const conn of this.connections.values()) {
        if (conn.open) {
          conn.send(pkt);
        }
      }
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send(pkt);
    }
  }

  private setUrlRoom(code: string): void {
    try {
      const url = new URL(window.location.href);
      if (code) {
        url.searchParams.set('room', code);
      } else {
        url.searchParams.delete('room');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore if URL update blocked
    }
  }

  private emitStatus(state: RoomStatusState, detail: string): void {
    this.status = state;
    this.cb.onStatusChange(state, this.roomCode, detail, this.getPlayerCount());
  }
}
