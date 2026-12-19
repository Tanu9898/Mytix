"use client";

import React, { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  QrCode,
  Search,
  LogOut,
  Flashlight,
  Volume2,
  VolumeX,
  CheckCircle2,
  XCircle,
  RefreshCw,
  UserCheck,
  DoorOpen,
  Camera,
  Check,
  X,
} from "lucide-react";
import { useAuthStore, useAuthHydrated } from "@/store/useAuthStore";
import api from "@/lib/api";
import { Html5Qrcode } from "html5-qrcode";

// Web Audio synthesizer for gate turnstile sounds (No external MP3 required)
function playGateSound(type: "SUCCESS" | "ERROR") {
  try {
    const AudioContext =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof window.AudioContext }).webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();

    if (type === "SUCCESS") {
      // Pleasant high-pitched double chime (Pass)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime); // A5
      osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.12); // D6
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } else {
      // Low buzz tone (Duplicate / Error)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(180, ctx.currentTime);
      osc.frequency.setValueAtTime(130, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.4, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
    }
  } catch {
    // Audio context may be restricted by autoplay policy until user gesture
  }
}

/** Computes SHA-256 hash of a string using Web Crypto API */
async function hashQrToken(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(token.trim());
  const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function getLocalManifest(eventId: string): Record<string, any> {
  try {
    const raw = localStorage.getItem(`mytix_manifest_${eventId}`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

type ScanWindow = { opensAt: string; closesAt: string; timezone: string };

function getLocalScanWindow(eventId: string): ScanWindow | null {
  try {
    const raw = localStorage.getItem(`mytix_scanwindow_${eventId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The same rule the server applies: a scan outside the event's window never uses the ticket. */
function checkLocalScanWindow(eventId: string, at: Date): { title: string; message: string } | null {
  const win = getLocalScanWindow(eventId);
  if (!win) return null;
  if (at < new Date(win.opensAt)) {
    const when = new Intl.DateTimeFormat("en-AU", {
      weekday: "short",
      day: "numeric",
      month: "long",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: win.timezone || "Australia/Sydney"
    }).format(new Date(win.opensAt));
    return { title: "TOO EARLY", message: `Entry opens on ${when}. Ask the guest to come back then. The ticket has not been used.` };
  }
  if (at > new Date(win.closesAt)) {
    return { title: "EVENT ENDED", message: "This event has ended. The ticket can no longer be used." };
  }
  return null;
}

function saveLocalManifest(eventId: string, manifest: Record<string, any>) {
  try {
    localStorage.setItem(`mytix_manifest_${eventId}`, JSON.stringify(manifest));
  } catch (err) {
    console.warn("Failed to save manifest to localStorage", err);
  }
}

function getOfflineQueue(eventId: string): any[] {
  try {
    const raw = localStorage.getItem(`mytix_offline_queue_${eventId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(eventId: string, queue: any[]) {
  try {
    localStorage.setItem(`mytix_offline_queue_${eventId}`, JSON.stringify(queue));
  } catch (err) {
    console.warn("Failed to save offline queue", err);
  }
}

/**
 * Safely purges offline manifests for events that are no longer accessible or active,
 * provided any queued scans for that event have already been 100% synced.
 */
function cleanupStaleManifests(accessibleEvents: { id: string }[]) {
  if (typeof window === "undefined" || !window.localStorage) return;

  try {
    const accessibleIds = new Set(accessibleEvents.map((e) => e.id));
    const keysToRemove: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("mytix_manifest_")) {
        const eventId = key.replace("mytix_manifest_", "");

        // If event is no longer in active/accessible list
        if (!accessibleIds.has(eventId)) {
          // Safety check: ensure offline queue is completely empty before deleting manifest
          const pendingQueue = getOfflineQueue(eventId);
          if (pendingQueue.length === 0) {
            keysToRemove.push(key);
            keysToRemove.push(`mytix_offline_queue_${eventId}`);
          }
        }
      }
    }

    // Safely remove after iteration to avoid index skipping
    keysToRemove.forEach((key) => {
      localStorage.removeItem(key);
    });

    if (keysToRemove.length > 0) {
      console.log(`[MYTIX Scanner] Purged ${keysToRemove.length / 2} stale event manifest(s) from localStorage.`);
    }
  } catch (err) {
    console.warn("Stale manifest cleanup error:", err);
  }
}

/** Stable per-device identifier so scan logs can tell gate devices apart. */
function getDeviceId(): string {
  const KEY = "mytix-scanner-device-id";
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = `web-${crypto.randomUUID()}`;
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return "web-unknown";
  }
}

export default function MobileScannerPage() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const hydrated = useAuthHydrated();

  const [activeTab, setActiveTab] = useState<"SCAN" | "SEARCH">("SCAN");
  const [events, setEvents] = useState<{ id: string; title: string }[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("");
  const gateName = user?.assignedGate || "Gate 1";
  const [stats, setStats] = useState<{
    checkedInCount: number;
    totalIssuedTickets: number;
    checkInRatePercent: string;
  } | null>(null);

  // Offline Caching & Background Sync State
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [offlineQueueCount, setOfflineQueueCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const isSyncingRef = useRef<boolean>(false);

  // Scanner State
  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<{
    status: "VALID" | "ALREADY_USED" | "INVALID" | "CANCELLED";
    granted: boolean;
    title: string;
    message: string;
    attendeeName?: string;
    ticketType?: string;
    seat?: string;
    previouslyUsedAt?: string;
    previouslyUsedGate?: string;
  } | null>(null);

  const [soundEnabled, setSoundEnabled] = useState(true);
  const [torchOn, setTorchOn] = useState(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scanLockRef = useRef<boolean>(false);
  // Serialises camera start/stop so a new start never overlaps a pending stop
  const cameraOpRef = useRef<Promise<void>>(Promise.resolve());
  // Latest values for the QR callback (the camera keeps the callback it was started with)
  const latestRef = useRef({ soundEnabled: true, gateName: "Gate 1", selectedEventId: "" });

  // Manual Search State
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [checkingInId, setCheckingInId] = useState<string | null>(null);

  const preloadManifest = async (eventId: string) => {
    if (!eventId) return;
    try {
      const res = await api.get(`/scan/manifest/${eventId}`);
      const validTickets = res.data?.data?.manifest || [];
      const scanWindow = res.data?.data?.scanWindow;
      if (scanWindow) localStorage.setItem(`mytix_scanwindow_${eventId}`, JSON.stringify(scanWindow));
      const manifestMap: Record<string, any> = {};

      // A local USED mark only stands while its scan still waits in the queue; once synced, the
      // server's word wins (it lists only tickets that are still VALID).
      const existing = getLocalManifest(eventId);
      const pendingHashes = new Set(
        await Promise.all(getOfflineQueue(eventId).map((q: { qrToken: string }) => hashQrToken(q.qrToken)))
      );
      validTickets.forEach((t: any) => {
        const keepLocal = pendingHashes.has(t.qrTokenHash) && existing[t.qrTokenHash]?.status === "USED";
        manifestMap[t.qrTokenHash] = {
          id: t.id,
          attendeeName: t.attendeeName || "Attendee",
          status: keepLocal ? "USED" : t.status || "VALID",
          usedAt: keepLocal ? existing[t.qrTokenHash]?.usedAt : undefined,
          usedGate: keepLocal ? existing[t.qrTokenHash]?.usedGate : undefined
        };
      });

      saveLocalManifest(eventId, manifestMap);
    } catch {
      // Manifest load failed (e.g. offline), retain existing cache
    }
  };

  const syncOfflineQueue = async (targetEventId?: string) => {
    const eventId = targetEventId || selectedEventId;
    if (!eventId || isSyncingRef.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    const queue = getOfflineQueue(eventId);
    if (queue.length === 0) {
      setOfflineQueueCount(0);
      return;
    }

    try {
      isSyncingRef.current = true;
      setIsSyncing(true);

      const res = await api.post("/scan/sync", {
        eventId,
        scans: queue
      });

      if (res.data?.status === "success" || res.status === 200) {
        saveOfflineQueue(eventId, []);
        setOfflineQueueCount(0);
        loadStats(eventId);
      }
    } catch (err) {
      console.warn("Background scan sync deferred:", err);
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  };

  const loadAccessibleEvents = async () => {
    try {
      const res = await api.get("/scan/events");
      if (res.data?.data && res.data.data.length > 0) {
        setEvents(res.data.data);
        cleanupStaleManifests(res.data.data);
        const initialId = user?.assignedEvent?.id || res.data.data[0].id;
        setSelectedEventId(initialId);
        loadStats(initialId);
        preloadManifest(initialId);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const loadStats = async (eventId: string) => {
    if (!eventId) return;
    try {
      const res = await api.get(`/scan/stats/${eventId}`);
      if (res.data?.data) {
        setStats(res.data.data);
      }
    } catch {
      // Non-critical telemetry
    }
  };

  const startCamera = () => {
    cameraOpRef.current = cameraOpRef.current.then(async () => {
      await stopCameraNow();
      try {
        setCameraError(null);
        const html5QrCode = new Html5Qrcode("qr-camera-viewport");
        scannerRef.current = html5QrCode;

        await html5QrCode.start(
          { facingMode: "environment" },
          {
            fps: 15,
            qrbox: { width: 260, height: 260 },
            aspectRatio: 1.0
          },
          (decodedText) => {
            void onQrCodeSuccess(decodedText);
          },
          () => {} // Ignore continuous non-detection frames
        );

        setIsScanning(true);
      } catch (err) {
        console.warn("Camera start error:", err);
        setCameraError(
          "Camera permission is required. Please tap 'Allow' when your browser asks for camera access."
        );
        setIsScanning(false);
      }
    });
    return cameraOpRef.current;
  };

  // Only call from inside the cameraOpRef queue
  const stopCameraNow = async () => {
    const scanner = scannerRef.current;
    scannerRef.current = null;
    if (scanner) {
      try {
        if (scanner.isScanning) await scanner.stop();
        scanner.clear();
      } catch {
        // Ignored
      }
    }
    setIsScanning(false);
    setTorchOn(false);
  };

  const stopCamera = () => {
    cameraOpRef.current = cameraOpRef.current.then(stopCameraNow);
    return cameraOpRef.current;
  };

  const toggleTorch = async () => {
    if (!scannerRef.current || !isScanning) return;
    try {
      const nextTorch = !torchOn;
      await scannerRef.current.applyVideoConstraints({
        advanced: [{ torch: nextTorch } as MediaTrackConstraintSet]
      });
      setTorchOn(nextTorch);
    } catch {
      alert("Flashlight/torch is not supported on this device's browser.");
    }
  };

  const dismissScanResult = () => {
    setScanResult(null);
    scanLockRef.current = false;
  };

  // 3. Scan Execution & Result Handling (Online with Seamless Offline Fallback)
  const onQrCodeSuccess = async (decodedText: string) => {
    if (scanLockRef.current) return;
    scanLockRef.current = true;
    const { soundEnabled, gateName, selectedEventId } = latestRef.current;
    const trimmedToken = decodedText.trim();

    // 1. If online, attempt live online check with 2.5s network timeout
    if (typeof navigator !== "undefined" && navigator.onLine) {
      try {
        const timeoutPromise = new Promise((_, reject) =>
          // Long enough for a slow server; only a real outage should fall back to offline checks.
          setTimeout(() => reject(new Error("NETWORK_TIMEOUT")), 8000)
        );
        const scanPromise = api.post("/scan", {
          qrToken: trimmedToken,
          gate: gateName,
          deviceId: getDeviceId(),
          ...(selectedEventId ? { eventId: selectedEventId } : {})
        });

        const res = (await Promise.race([scanPromise, timeoutPromise])) as any;
        const data = res.data?.data;

        if (data?.granted) {
          if (soundEnabled) playGateSound("SUCCESS");
          if (navigator.vibrate) navigator.vibrate([100]);

          // Update local manifest
          try {
            const tokenHash = await hashQrToken(trimmedToken);
            const manifest = getLocalManifest(selectedEventId);
            if (manifest[tokenHash]) {
              manifest[tokenHash].status = "USED";
              manifest[tokenHash].usedAt = new Date().toISOString();
              manifest[tokenHash].usedGate = gateName;
              saveLocalManifest(selectedEventId, manifest);
            }
          } catch {
            // Non-critical local update
          }

          setScanResult({
            status: "VALID",
            granted: true,
            title: "ENTRY GRANTED",
            message: data.message || "Ticket is valid. Allow entry.",
            attendeeName: data.attendeeName,
            ticketType: data.ticketTypeName,
            seat: data.seat
          });

          if (selectedEventId) loadStats(selectedEventId);

          // The result stays on screen until staff close it.
        } else {
          if (soundEnabled) playGateSound("ERROR");
          if (navigator.vibrate) navigator.vibrate([200, 100, 200]);

          setScanResult({
            status: data?.result === "ALREADY_USED" ? "ALREADY_USED" : "INVALID",
            granted: false,
            title:
              data?.result === "ALREADY_USED"
                ? "ALREADY CHECKED IN"
                : data?.result === "WRONG_EVENT"
                  ? "WRONG EVENT"
                  : data?.reason === "TOO_EARLY"
                    ? "TOO EARLY"
                    : data?.reason === "EVENT_ENDED"
                      ? "EVENT ENDED"
                      : "ENTRY DENIED",
            message: data?.message || "This ticket cannot be used. Do not allow entry.",
            attendeeName: data?.attendeeName,
            previouslyUsedAt: data?.previouslyUsedAt,
            previouslyUsedGate: data?.previouslyUsedGate
          });

          // The result stays on screen until staff close it.
        }
        return;
      } catch (err: any) {
        const isNetworkProblem =
          err?.message === "NETWORK_TIMEOUT" ||
          !err?.response ||
          err?.code === "ECONNABORTED" ||
          err?.code === "ERR_NETWORK" ||
          (err?.response && err.response.status >= 500);

        if (!isNetworkProblem) {
          // Explicit validation rejection from server
          if (soundEnabled) playGateSound("ERROR");
          if (navigator.vibrate) navigator.vibrate([200, 100, 200]);

          const errData = err.response?.data;
          const errMessage = errData?.message || errData?.error?.message || "Invalid QR code format.";
          setScanResult({
            status: "INVALID",
            granted: false,
            title: "CANNOT SCAN",
            message: errMessage
          });

          // The result stays on screen until staff close it.
          return;
        }
        // If network problem, seamlessly fall through to local offline verification
      }
    }

    // 2. Local Offline Verification Fallback
    try {
      const tokenHash = await hashQrToken(trimmedToken);
      const manifest = getLocalManifest(selectedEventId);
      const cachedTicket = manifest[tokenHash];

      if (!cachedTicket) {
        if (soundEnabled) playGateSound("ERROR");
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);

        setScanResult({
          status: "INVALID",
          granted: false,
          title: "TICKET NOT FOUND",
          message: "No internet, and this ticket is not on the saved list for this event. Check the event at the top, or wait for the internet to return."
        });

        // The result stays on screen until staff close it.
        return;
      }

      if (cachedTicket.status === "USED") {
        if (soundEnabled) playGateSound("ERROR");
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);

        const usedTime = cachedTicket.usedAt
          ? new Intl.DateTimeFormat("en-AU", { timeStyle: "medium" }).format(new Date(cachedTicket.usedAt))
          : "earlier";

        setScanResult({
          status: "ALREADY_USED",
          granted: false,
          title: "ALREADY CHECKED IN",
          message: `This ticket was already used at ${cachedTicket.usedGate || "this gate"} at ${usedTime}. Do not allow entry.`,
          attendeeName: cachedTicket.attendeeName,
          previouslyUsedAt: cachedTicket.usedAt,
          previouslyUsedGate: cachedTicket.usedGate
        });

        // The result stays on screen until staff close it.
        return;
      }

      const outsideWindow = checkLocalScanWindow(selectedEventId, new Date());
      if (outsideWindow) {
        if (soundEnabled) playGateSound("ERROR");
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setScanResult({
          status: "INVALID",
          granted: false,
          title: outsideWindow.title,
          message: outsideWindow.message,
          attendeeName: cachedTicket.attendeeName
        });
        return;
      }

      // Ticket is valid!
      const nowIso = new Date().toISOString();
      cachedTicket.status = "USED";
      cachedTicket.usedAt = nowIso;
      cachedTicket.usedGate = gateName;
      saveLocalManifest(selectedEventId, manifest);

      // Save to offline queue
      const queue = getOfflineQueue(selectedEventId);
      queue.push({
        qrToken: trimmedToken,
        gate: gateName,
        deviceId: getDeviceId(),
        scannedAt: nowIso
      });
      saveOfflineQueue(selectedEventId, queue);
      setOfflineQueueCount(queue.length);

      if (soundEnabled) playGateSound("SUCCESS");
      if (navigator.vibrate) navigator.vibrate([100]);

      setScanResult({
        status: "VALID",
        granted: true,
        title: "ENTRY GRANTED",
        message: "Ticket is valid. Allow entry. (No internet: this scan will be saved when the connection returns.)",
        attendeeName: cachedTicket.attendeeName,
        ticketType: "Valid Admission"
      });

      // The result stays on screen until staff close it.
    } catch (offlineErr) {
      console.error("Offline scan error:", offlineErr);
      if (soundEnabled) playGateSound("ERROR");
      setScanResult({
        status: "INVALID",
        granted: false,
        title: "SCAN ERROR",
        message: "This QR code could not be read. Try scanning again."
      });
      // The result stays on screen until staff close it.
    }
  };

  // Keep the QR callback's view of state current
  useEffect(() => {
    latestRef.current = { soundEnabled, gateName, selectedEventId };
  }, [soundEnabled, gateName, selectedEventId]);

  // 0. Automatic network monitoring and periodic sync
  useEffect(() => {
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);

    const handleOnline = () => {
      setIsOnline(true);
      syncOfflineQueue();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const syncInterval = setInterval(() => {
      if (typeof navigator !== "undefined" && navigator.onLine) {
        syncOfflineQueue();
      }
    }, 15000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(syncInterval);
    };
  }, [selectedEventId]);

  useEffect(() => {
    if (selectedEventId) {
      const queue = getOfflineQueue(selectedEventId);
      setOfflineQueueCount(queue.length);
      preloadManifest(selectedEventId);
    }
  }, [selectedEventId]);

  // 1. Authentication guard & events load
  const userId = user?.id;
  useEffect(() => {
    if (!hydrated) return;
    if (!userId) {
      router.replace("/login");
      return;
    }
    loadAccessibleEvents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, userId]);

  // 2. Camera QR scanner lifecycle
  useEffect(() => {
    if (activeTab !== "SCAN" || !selectedEventId) {
      stopCamera();
      return;
    }
    startCamera();
    return () => {
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, selectedEventId]);

  // 4. Manual Search Handlers
  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId || !searchQuery.trim() || searchQuery.length < 2) return;
    setIsSearching(true);
    try {
      const res = await api.get(`/scan/search?eventId=${selectedEventId}&query=${encodeURIComponent(searchQuery.trim())}`);
      setSearchResults(res.data?.data || []);
    } catch (err) {
      console.error(err);
    } finally {
      setIsSearching(false);
    }
  };

  const handleManualCheckIn = async (ticketId: string) => {
    setCheckingInId(ticketId);
    try {
      const res = await api.post("/scan/manual-checkin", {
        ticketId,
        gate: gateName
      });
      if (res.data?.data?.success) {
        if (soundEnabled) playGateSound("SUCCESS");
        // Update ticket in local search results
        setSearchResults(prev => prev.map(t => t.id === ticketId ? { ...t, status: "USED", usedGate: gateName } : t));
        if (selectedEventId) loadStats(selectedEventId);
      } else {
        alert(res.data?.data?.message || "Failed to check in.");
      }
    } catch (err) {
      const errData = (err as { response?: { data?: { message?: string; error?: { message?: string } } } }).response?.data;
      alert(errData?.error?.message || errData?.message || "Error checking in ticket.");
    } finally {
      setCheckingInId(null);
    }
  };

  const handleLogout = async () => {
    await stopCamera();
    await logout();
    router.push("/login");
  };

  if (!hydrated || !user) {
    return (
      <div className="h-[100dvh] w-full bg-[#070b13] flex items-center justify-center">
        <div className="h-8 w-8 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />
      </div>
    );
  }

  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full max-w-lg mx-auto bg-[#070b13] text-white flex flex-col justify-between relative select-none overflow-hidden touch-manipulation pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)]">
      
      {/* ================= TOP HEADER (Event & Gate Bar) ================= */}
      <header className="px-3.5 py-2.5 sm:px-4 sm:py-3 bg-[#0d131f] border-b border-slate-800/90 space-y-2.5 shrink-0 z-30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-amber-400 text-slate-950 flex items-center justify-center font-semibold text-[13px] shrink-0 shadow-xs">
              M
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="text-[13px] sm:text-[13px] font-semibold uppercase tracking-wider text-amber-400 truncate">
                  Turnstile Scanner
                </p>
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              </div>
              <p className="text-xs sm:text-[13px] font-semibold text-slate-300 truncate">
                Staff: <span className="text-white font-semibold">{user?.staffId || user?.name}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Live Connection & Offline Queue Pill */}
            {isSyncing ? (
              <span className="px-2.5 py-1 rounded-xl bg-blue-500/20 text-blue-300 border border-blue-500/30 text-[11px] font-bold flex items-center gap-1">
                <RefreshCw className="w-3 h-3 animate-spin" />
                <span>Syncing</span>
              </span>
            ) : !isOnline || offlineQueueCount > 0 ? (
              <button
                type="button"
                onClick={() => syncOfflineQueue()}
                className="px-2.5 py-1 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer active:scale-95 transition"
                title="Tap to sync pending offline scans"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                <span>{!isOnline ? "Offline" : "Queued"} ({offlineQueueCount})</span>
              </button>
            ) : (
              <span className="px-2.5 py-1 rounded-xl bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>Online</span>
              </span>
            )}

            <button
              onClick={handleLogout}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer flex items-center gap-1 text-[13px] font-semibold active:scale-95"
              title="Sign Out"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden xs:inline">Exit</span>
            </button>
          </div>
        </div>

        {/* Event Selector & Gate Badge */}
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <select
              value={selectedEventId}
              onChange={(e) => {
                setSelectedEventId(e.target.value);
                loadStats(e.target.value);
              }}
              className="w-full bg-[#161f31] border border-slate-700/80 rounded-xl px-2.5 py-2 text-[13px] font-semibold text-white outline-none focus:border-amber-400 truncate"
            >
              {events.map((ev) => (
                <option key={ev.id} value={ev.id} className="bg-slate-900 text-white">
                  {ev.title}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800/90 border border-slate-700/60 text-slate-200 text-[13px] font-semibold shrink-0">
            <DoorOpen className="w-3.5 h-3.5 text-amber-400" />
            <span className="truncate max-w-[85px]">{gateName}</span>
          </div>
        </div>

        {/* Check-In Progress Bar */}
        {stats && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs sm:text-[13px] font-semibold">
              <span className="text-slate-400">Venue Capacity:</span>
              <span className="text-amber-400 font-semibold">
                {stats.checkedInCount} / {stats.totalIssuedTickets} ({stats.checkInRatePercent})
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div 
                className="h-full bg-linear-to-r from-amber-500 to-amber-300 transition-all duration-500 rounded-full"
                style={{ width: `${Math.min(100, parseFloat(stats.checkInRatePercent) || 0)}%` }}
              />
            </div>
          </div>
        )}
      </header>

      {/* ================= MAIN CONTENT ================= */}
      <main className="flex-1 flex flex-col p-3 sm:p-4 relative overflow-hidden min-h-0">
        
        {/* TAB 1: CAMERA SCANNER */}
        {activeTab === "SCAN" && (
          <div className="flex-1 flex flex-col justify-between space-y-3 min-h-0">
            
            {/* Camera Frame Container */}
            <div className="relative flex-1 w-full rounded-xl sm:rounded-xl overflow-hidden bg-black border-2 border-slate-800 flex items-center justify-center min-h-0 shadow-inner">
              
              {/* HTML5 QR Code Video Target */}
              <div id="qr-camera-viewport" className="w-full h-full object-cover [&>video]:w-full [&>video]:h-full [&>video]:object-cover" />

              {/* Glowing Corner Overlays & Target Frame */}
              <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                <div className="relative w-[min(250px,70vw)] h-[min(250px,70vw)] border-2 border-amber-400/40 rounded-xl shadow-[0_0_40px_rgba(251,191,36,0.15)] flex items-center justify-center">
                  
                  {/* Neon Amber Targeting Corners */}
                  <div className="absolute -top-1 -left-1 w-6 h-6 border-t-4 border-l-4 border-amber-400 rounded-tl-xl" />
                  <div className="absolute -top-1 -right-1 w-6 h-6 border-t-4 border-r-4 border-amber-400 rounded-tr-xl" />
                  <div className="absolute -bottom-1 -left-1 w-6 h-6 border-b-4 border-l-4 border-amber-400 rounded-bl-xl" />
                  <div className="absolute -bottom-1 -right-1 w-6 h-6 border-b-4 border-r-4 border-amber-400 rounded-br-xl" />

                  {/* Animated Laser Scanning Line */}
                  {isScanning && !scanResult && (
                    <div className="w-full h-0.5 bg-linear-to-r from-transparent via-amber-400 to-transparent shadow-[0_0_12px_rgba(251,191,36,0.8)] animate-pulse" />
                  )}
                </div>
              </div>

              {/* Camera Error / Permission Fallback */}
              {cameraError && (
                <div className="absolute inset-0 bg-slate-950/95 p-5 flex flex-col items-center justify-center text-center space-y-3 z-10">
                  <div className="w-12 h-12 rounded-full bg-rose-500/20 text-rose-400 flex items-center justify-center">
                    <Camera className="w-6 h-6" />
                  </div>
                  <h4 className="font-semibold text-sm text-white">Camera Permission Needed</h4>
                  <p className="text-[13px] text-slate-400 leading-relaxed max-w-xs">{cameraError}</p>
                  <button
                    onClick={startCamera}
                    className="px-5 py-2.5 rounded-xl bg-amber-400 text-slate-950 font-semibold text-[13px] hover:bg-amber-300 transition active:scale-95 cursor-pointer"
                  >
                    Allow Camera & Retry
                  </button>
                </div>
              )}

              {/* Instant Scan Result Popup Banner (Tap-To-Dismiss for fast gate flow) */}
              {scanResult && (
                <div
                  role="alertdialog"
                  aria-label={scanResult.title}
                  className={`absolute inset-0 z-20 flex flex-col items-center justify-center p-5 text-center ${
                    scanResult.granted 
                      ? "bg-emerald-950/95 border-4 border-emerald-400" 
                      : scanResult.status === "ALREADY_USED"
                        ? "bg-rose-950/95 border-4 border-rose-500"
                        : "bg-amber-950/95 border-4 border-amber-400"
                  }`}
                >
                  {/* Only staff close the result; it never disappears on its own or on a stray tap. */}
                  <button
                    type="button"
                    onClick={dismissScanResult}
                    aria-label="Close result"
                    className="absolute top-3 right-3 w-11 h-11 rounded-full bg-black/40 border border-white/20 text-white flex items-center justify-center"
                  >
                    <X className="w-6 h-6" />
                  </button>
                  <div className="space-y-2.5 max-w-xs">
                    {scanResult.granted ? (
                      <div className="w-16 h-16 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center mx-auto shadow-[0_0_30px_rgba(16,185,129,0.5)]">
                        <Check className="w-10 h-10 stroke-[3]" />
                      </div>
                    ) : (
                      <div className="w-16 h-16 rounded-full bg-rose-500 text-white flex items-center justify-center mx-auto shadow-[0_0_30px_rgba(244,63,94,0.5)]">
                        <XCircle className="w-10 h-10 stroke-[2.5]" />
                      </div>
                    )}

                    <h2 className="text-2xl font-semibold tracking-tight text-white uppercase">
                      {scanResult.title}
                    </h2>

                    {scanResult.attendeeName && (
                      <div className="p-3 rounded-xl bg-black/40 border border-white/10 space-y-1">
                        <p className="text-sm font-semibold text-white">{scanResult.attendeeName}</p>
                        {scanResult.ticketType && (
                          <p className="text-[13px] font-semibold text-amber-300">{scanResult.ticketType}</p>
                        )}
                        {scanResult.seat && (
                          <p className="text-[13px] font-semibold text-slate-300">Seat: {scanResult.seat}</p>
                        )}
                      </div>
                    )}

                    {scanResult.previouslyUsedAt && (
                      <div className="p-2.5 rounded-xl bg-rose-900/40 border border-rose-500/30 text-rose-200 text-[13px] space-y-0.5">
                        <p className="font-semibold">Scanned at: {new Date(scanResult.previouslyUsedAt).toLocaleTimeString()}</p>
                        {scanResult.previouslyUsedGate && (
                          <p className="text-[13px] text-rose-300">Gate: {scanResult.previouslyUsedGate}</p>
                        )}
                      </div>
                    )}

                    <p className="text-[13px] text-slate-200 font-medium">
                      {scanResult.message}
                    </p>

                    <button
                      type="button"
                      onClick={dismissScanResult}
                      className="mt-3 w-full py-3 rounded-xl bg-white text-slate-950 text-sm font-semibold"
                    >
                      Scan next
                    </button>
                  </div>
                </div>
              )}

            </div>

            {/* Viewfinder Bottom Controls (Torch & Audio) - Large Touch Targets */}
            <div className="grid grid-cols-2 gap-2.5 shrink-0">
              <button
                type="button"
                onClick={toggleTorch}
                className={`flex items-center justify-center gap-2 py-3 rounded-xl text-[13px] font-semibold border transition cursor-pointer active:scale-95 ${
                  torchOn 
                    ? "bg-amber-400 text-slate-950 border-amber-400 shadow-md"
                    : "bg-slate-900/90 text-slate-300 border-slate-800 hover:bg-slate-800"
                }`}
              >
                <Flashlight className="w-4 h-4 shrink-0" />
                <span>Torch {torchOn ? "ON" : "OFF"}</span>
              </button>

              <button
                type="button"
                onClick={() => setSoundEnabled(!soundEnabled)}
                className={`flex items-center justify-center gap-2 py-3 rounded-xl text-[13px] font-semibold border transition cursor-pointer active:scale-95 ${
                  soundEnabled 
                    ? "bg-slate-900/90 text-slate-300 border-slate-800"
                    : "bg-rose-950/60 text-rose-300 border-rose-800"
                }`}
              >
                {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <VolumeX className="w-4 h-4 text-rose-400 shrink-0" />}
                <span>Sound {soundEnabled ? "ON" : "MUTE"}</span>
              </button>
            </div>

          </div>
        )}

        {/* TAB 2: MANUAL SEARCH & CHECK-IN */}
        {activeTab === "SEARCH" && (
          <div className="flex-1 flex flex-col space-y-3 min-h-0">
            
            {/* Search Input with 16px font to prevent mobile Safari auto-zoom */}
            <form onSubmit={handleSearch} className="flex gap-2 shrink-0">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Guest name or Order ID..."
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="w-full bg-[#161f31] border border-slate-700/80 rounded-xl pl-10 pr-8 py-3 text-base sm:text-[13px] font-semibold text-white outline-none focus:border-amber-400 transition"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchResults([]);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1 text-[13px]"
                  >
                    ✕
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={isSearching}
                className="px-4 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-[13px] font-semibold transition shrink-0 cursor-pointer active:scale-95"
              >
                {isSearching ? <RefreshCw className="w-4 h-4 animate-spin" /> : "Search"}
              </button>
            </form>

            {/* Results List (Touch Scrollable) */}
            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 min-h-0">
              {searchResults.length === 0 ? (
                <div className="py-12 sm:py-16 text-center text-slate-500 space-y-2">
                  <UserCheck className="w-8 h-8 mx-auto text-slate-600" />
                  <p className="text-[13px] text-slate-500">Search Attendees by Name or Order ID</p>
                  <p className="text-[13px] text-slate-600 max-w-xs mx-auto">
                    Use this lookup if an attendee&apos;s phone battery died or their screen is cracked.
                  </p>
                </div>
              ) : (
                searchResults.map((ticket) => (
                  <div 
                    key={ticket.id}
                    className="p-3.5 rounded-xl bg-[#0f172a] border border-slate-800 flex items-center justify-between gap-3 shadow-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-[13px] font-semibold text-white truncate">{ticket.attendeeName}</p>
                      <p className="text-[13px] font-semibold text-amber-400 truncate">{ticket.ticketTypeName}</p>
                      {ticket.seat && (
                        <p className="text-xs text-slate-400">Seat: {ticket.seat}</p>
                      )}
                    </div>

                    <div className="shrink-0">
                      {ticket.status === "USED" ? (
                        <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 text-slate-400 text-[13px] font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5 text-slate-500" />
                          Checked In
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={checkingInId === ticket.id}
                          onClick={() => handleManualCheckIn(ticket.id)}
                          className="inline-flex items-center gap-1 px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-[13px] font-semibold transition cursor-pointer active:scale-95 shadow-xs"
                        >
                          {checkingInId === ticket.id ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            "Check In"
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

          </div>
        )}

      </main>

      {/* ================= BOTTOM NAVIGATION TABS (Safe Area Padded) ================= */}
      <nav className="p-2.5 sm:p-3 bg-[#0d131f] border-t border-slate-800/90 grid grid-cols-2 gap-2 shrink-0 z-30">
        <button
          type="button"
          onClick={() => setActiveTab("SCAN")}
          className={`flex items-center justify-center gap-2 py-3 rounded-xl text-[13px] font-semibold transition cursor-pointer active:scale-95 ${
            activeTab === "SCAN"
              ? "bg-amber-400 text-slate-950 shadow-md shadow-amber-400/20"
              : "bg-slate-900 text-slate-400 hover:text-white"
          }`}
        >
          <QrCode className="w-4 h-4 shrink-0" />
          <span>Camera Scanner</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("SEARCH")}
          className={`flex items-center justify-center gap-2 py-3 rounded-xl text-[13px] font-semibold transition cursor-pointer active:scale-95 ${
            activeTab === "SEARCH"
              ? "bg-amber-400 text-slate-950 shadow-md shadow-amber-400/20"
              : "bg-slate-900 text-slate-400 hover:text-white"
          }`}
        >
          <Search className="w-4 h-4 shrink-0" />
          <span>Manual Lookup</span>
        </button>
      </nav>

    </div>
  );
}
