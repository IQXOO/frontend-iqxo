"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Briefcase,
  Clock,
  MapPin,
  Save,
  Check,
  X,
  Upload,
  Loader2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  CalendarPlus,
  Calendar,
  Repeat,
  Trash2,
  Plus,
} from "lucide-react";
import { useApp, toLocalDateStr } from "../../lib/store";
import { supabase } from "../../lib/supabase";
import {
  devError,
  devLog,
  getFriendlyErrorMessage,
  withAsyncDiagnostics,
} from "../../lib/logger";
import { useToast } from "../../hooks/use-toast";
import { WorkScheduleSkeleton } from "./skeleton";
import { compressImage } from "../../lib/compress-image";

// ─── Types ────────────────────────────────────────────────────────────────────
interface WorkDay {
  id?: string;
  day_of_week: number;
  shift_date?: string | null;
  is_recurring: boolean;
  start_time: string;
  end_time: string;
  is_active: boolean;
  location?: string;
  schedule_label: string; // which named schedule this belongs to
}

interface AIShift {
  date?: string | null;
  day_name: string;
  start: string;
  end: string;
  is_overnight?: boolean;
  location?: string | null;
  notes?: string | null;
}

interface AIScheduleResult {
  schedule_type?: "dated" | "recurring";
  week_range?: { from?: string | null; to?: string | null } | null;
  person_name_found: string;
  found: boolean;
  shifts?: AIShift[];
  location?: string | null;
  notes?: string | null;
  raw_text?: string;
  error?: string;
  total_usage?: string | number;
}

const DEFAULT_WORK_DAY = {
  start_time: "09:00",
  end_time: "17:00",
  is_active: true,
  location: "",
};

const DAY_NAME_TO_DOW: Record<string, number> = {
  sunday: 0,
  sun: 0,
  dimanche: 0,
  dim: 0,
  الأحد: 0,
  احد: 0,
  monday: 1,
  mon: 1,
  lundi: 1,
  lun: 1,
  الاثنين: 1,
  اثنين: 1,
  tuesday: 2,
  tue: 2,
  mardi: 2,
  mar: 2,
  الثلاثاء: 2,
  ثلاثاء: 2,
  wednesday: 3,
  wed: 3,
  mercredi: 3,
  mer: 3,
  الأربعاء: 3,
  اربعاء: 3,
  thursday: 4,
  thu: 4,
  jeudi: 4,
  jeu: 4,
  الخميس: 4,
  خميس: 4,
  friday: 5,
  fri: 5,
  vendredi: 5,
  ven: 5,
  الجمعة: 5,
  جمعة: 5,
  saturday: 6,
  sat: 6,
  samedi: 6,
  sam: 6,
  السبت: 6,
  سبت: 6,
};

function parseDayOfWeek(dayName?: string, dateStr?: string): number {
  if (dayName) {
    const clean = dayName.toLowerCase().trim();
    if (DAY_NAME_TO_DOW[clean] !== undefined) {
      return DAY_NAME_TO_DOW[clean];
    }
    // Substring match e.g. "THU 11/12" contains "thu"
    for (const [key, dow] of Object.entries(DAY_NAME_TO_DOW)) {
      if (clean.includes(key)) {
        return dow;
      }
    }
  }
  if (dateStr) {
    try {
      const s = dateStr.trim();
      const mIso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (mIso) {
        return new Date(parseInt(mIso[1], 10), parseInt(mIso[2], 10) - 1, parseInt(mIso[3], 10), 12, 0, 0).getDay();
      }
      const mUs = s.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{4}))?$/);
      if (mUs) {
        const year = mUs[3] ? parseInt(mUs[3], 10) : new Date().getFullYear();
        return new Date(year, parseInt(mUs[1], 10) - 1, parseInt(mUs[2], 10), 12, 0, 0).getDay();
      }
      const d = new Date(s.includes("T") ? s : `${s}T12:00:00`);
      if (!isNaN(d.getTime())) {
        return d.getDay();
      }
    } catch {}
  }
  return -1;
}

const generateId = () => Math.random().toString(36).substring(2, 9);

function nextDatesForDow(dow: number, count = 3): string[] {
  const dates: string[] = [];
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  let checked = 0;
  while (dates.length < count && checked < 28) {
    if (d.getDay() === dow) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      dates.push(`${year}-${month}-${day}`);
    }
    d.setDate(d.getDate() + 1);
    checked++;
  }
  return dates;
}

function fmtDate(iso: string, language: string, includeYear?: boolean): string {
  try {
    const d = new Date(iso + "T12:00:00");
    const showYear = includeYear ?? d.getFullYear() !== new Date().getFullYear();
    const opts: Intl.DateTimeFormatOptions = {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(showYear ? { year: "numeric" } : {}),
    };
    if (language === "ar") return d.toLocaleDateString("ar-SA", opts);
    if (language === "fr") return d.toLocaleDateString("fr-FR", opts);
    return d.toLocaleDateString("en-US", opts);
  } catch {
    return iso;
  }
}

// ─── Component ────────────────────────────────────────────────────────────────
export function WorkScheduleView() {
  const { user, language, addEvent, events, setTotalUsage, refreshEvents, loading: storeLoading } = useApp();
  const { toast } = useToast();
  const isRTL = language === "ar";

  const displayName: string =
    user?.user_metadata?.full_name || user?.email?.split("@")[0] || "";

  const [scheduleNameOverride, setScheduleNameOverride] = useState("");
  const searchName = scheduleNameOverride.trim() || displayName;

  const DAY_NAMES =
    language === "ar"
      ? [
          "الأحد",
          "الاثنين",
          "الثلاثاء",
          "الأربعاء",
          "الخميس",
          "الجمعة",
          "السبت",
        ]
      : language === "fr"
        ? [
            "Dimanche",
            "Lundi",
            "Mardi",
            "Mercredi",
            "Jeudi",
            "Vendredi",
            "Samedi",
          ]
        : [
            "Sunday",
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
          ];

  const DAY_SHORT =
    language === "ar"
      ? ["أح", "اث", "ثل", "أر", "خم", "جم", "سب"]
      : language === "fr"
        ? ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"]
        : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // ── State ──────────────────────────────────────────────────────────────────
  const [allRows, setAllRows] = useState<WorkDay[]>([]); // ALL rows for ALL labels
  const [labels, setLabels] = useState<string[]>(["Main"]); // ordered list of schedule names
  const [activeLabel, setActiveLabel] = useState("Main");
  const [renamingLabel, setRenamingLabel] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [globalLocation, setGlobalLocation] = useState("");
  const [showEditor, setShowEditor] = useState(false);

  // Upload / AI state
  const [showNamePrompt, setShowNamePrompt] = useState(false);
  const [uploadState, setUploadState] = useState<
    "idle" | "analyzing" | "review" | "error"
  >("idle");
  const [uploadError, setUploadError] = useState("");
  const [aiResult, setAiResult] = useState<AIScheduleResult | null>(null);
  const [deleting, setDeleting] = useState(false);

  const userId = user?.id;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hasUnsavedChangesRef = useRef(false);
  const isAnalyzingRef = useRef(false);
  const today = new Date().getDay();

  // ── FAB scroll visibility (matches Home page behaviour) ────────────────────
  const [fabVisible, setFabVisible] = useState(true);

  useEffect(() => {
    let lastY = typeof window !== "undefined" ? window.scrollY : 0;
    let ticking = false;
    const onScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          const y = window.scrollY;
          if (y > lastY + 8) {
            if (!showNamePrompt) {
              setFabVisible((prev) => (prev ? false : prev));
            }
          } else if (y < lastY - 8) {
            setFabVisible((prev) => (prev ? prev : true));
          }
          lastY = y;
          ticking = false;
        });
        ticking = true;
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [showNamePrompt]);

  // ── Derived: rows for the active label only ────────────────────────────────
  const todayIso = toLocalDateStr();
  const schedule = allRows.filter((r) => r.schedule_label === activeLabel);
  const activeDays = schedule.filter((d) => d.is_active);
  const activeIsRecurring =
    schedule.length === 0 ? true : schedule.some((d) => d.is_recurring);

  // Shifts that actually apply to TODAY (across active schedule: recurring weekday OR exact todayIso)
  const isRowOnDate = (r: WorkDay, dateIso: string, dow: number) =>
    r.is_recurring ? r.day_of_week === dow : r.shift_date === dateIso;

  const todayShifts = schedule.filter(
    (d) => d.is_active && isRowOnDate(d, todayIso, today),
  );

  // Current week Sunday..Saturday ISO map for Today Card weekly strip
  const currentWeekIsoByDow = (() => {
    const now = new Date();
    const sunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
    const map: Record<number, string> = {};
    for (let i = 0; i < 7; i++) {
      const d = new Date(sunday);
      d.setDate(sunday.getDate() + i);
      map[i] = toLocalDateStr(d);
    }
    return map;
  })();

  // Upcoming dated schedule summary when today has no shifts
  const nextDatedShift = schedule
    .filter((d) => d.is_active && !d.is_recurring && d.shift_date && d.shift_date > todayIso)
    .sort((a, b) => (a.shift_date || "").localeCompare(b.shift_date || ""))[0];

  // ── Load from Supabase ─────────────────────────────────────────────────────
  const loadSchedule = useCallback(async (force = false) => {
    if (!userId) return;
    if (!force && (hasUnsavedChangesRef.current || isAnalyzingRef.current)) return;
    setLoading(true);
    try {
      // SECURITY: ensure Supabase Row Level Security (RLS) is enabled for
      // `work_schedules` so users cannot access other users' rows. Client-side
      // filters (eq("user_id", ...)) are not a security boundary.
      let { data, error: loadErr } = await supabase
        .from("work_schedules")
        .select(
          "id,user_id,day_of_week,shift_date,is_recurring,start_time,end_time,is_active,location,schedule_label,updated_at",
        )
        .eq("user_id", userId)
        .order("day_of_week");

      if (loadErr && /shift_date|is_recurring|column/i.test(loadErr.message || "")) {
        const fallback = await supabase
          .from("work_schedules")
          .select(
            "id,user_id,day_of_week,start_time,end_time,is_active,location,schedule_label,updated_at",
          )
          .eq("user_id", userId)
          .order("day_of_week");
        data = fallback.data as any;
        loadErr = fallback.error;
      }
      if (loadErr) throw loadErr;

      // Never overwrite unsaved AI results or edits if an async refresh finished late
      if (!force && (hasUnsavedChangesRef.current || isAnalyzingRef.current)) return;

      devLog("WorkSchedule", "Schedule load completed", {
        rowCount: data?.length ?? 0,
      });
      if (data?.length) {
        const rows: WorkDay[] = (data as any[]).map((r) => ({
          id: r.id || generateId(),
          day_of_week: r.day_of_week,
          shift_date: r.shift_date ?? null,
          is_recurring: r.is_recurring ?? true,
          start_time: r.start_time,
          end_time: r.end_time,
          is_active: r.is_active,
          location: r.location ?? "",
          schedule_label: r.schedule_label ?? "Main",
        }));
        setAllRows(rows);
        // Build ordered label list preserving insertion order
        const seen: string[] = [];
        for (const r of rows) {
          if (!seen.includes(r.schedule_label)) seen.push(r.schedule_label);
        }
        setLabels(seen.length ? seen : ["Main"]);
        setActiveLabel((prev) => (seen.includes(prev) ? prev : (seen[0] ?? "Main")));
        const first = rows.find((r) => r.is_active && r.location);
        if (first?.location) setGlobalLocation(first.location);
      } else {
        setAllRows([]);
      }
    } catch (error) {
      devError("WorkSchedule", "Failed to load schedule", error, {
        userId,
      });
      toast({
        title: "Couldn't load work schedule",
        description: "Please refresh and try again.",
        variant: "destructive",
      });
      setError("Could not load work schedule. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule]);

  // ── Day editor helpers (scoped to activeLabel) ─────────────────────────────
  const toggleDay = (dow: number) => {
    hasUnsavedChangesRef.current = true;
    setAllRows((prev) => {
      const dayShifts = prev.filter(
        (d) => d.day_of_week === dow && d.schedule_label === activeLabel,
      );
      if (dayShifts.length > 0) {
        // Toggle off: remove all shifts for this day
        return prev.filter(
          (d) => !(d.day_of_week === dow && d.schedule_label === activeLabel),
        );
      } else {
        // Toggle on: add one default shift preserving active tab's recurrence mode
        const recurring = activeIsRecurring;
        return [
          ...prev,
          {
            id: generateId(),
            day_of_week: dow,
            shift_date: recurring ? null : nextDatesForDow(dow, 1)[0] || null,
            is_recurring: recurring,
            ...DEFAULT_WORK_DAY,
            location: globalLocation,
            schedule_label: activeLabel,
          },
        ].sort(
          (a, b) =>
            (a.shift_date || "").localeCompare(b.shift_date || "") ||
            a.day_of_week - b.day_of_week,
        );
      }
    });
  };

  const addShift = (dow: number, shiftDate?: string | null) => {
    hasUnsavedChangesRef.current = true;
    const recurring = activeIsRecurring;
    setAllRows((prev) =>
      [
        ...prev,
        {
          id: generateId(),
          day_of_week: dow,
          shift_date: recurring ? null : shiftDate || nextDatesForDow(dow, 1)[0] || null,
          is_recurring: recurring,
          ...DEFAULT_WORK_DAY,
          location: globalLocation,
          schedule_label: activeLabel,
        },
      ].sort(
        (a, b) =>
          (a.shift_date || "").localeCompare(b.shift_date || "") ||
          a.day_of_week - b.day_of_week,
      ),
    );
  };

  const toggleActiveRecurrence = (nextRecurring: boolean) => {
    hasUnsavedChangesRef.current = true;
    setAllRows((prev) =>
      prev.map((d) => {
        if (d.schedule_label !== activeLabel) return d;
        return {
          ...d,
          is_recurring: nextRecurring,
          shift_date:
            !nextRecurring && !d.shift_date
              ? nextDatesForDow(d.day_of_week, 1)[0] || null
              : d.shift_date ?? null,
        };
      }),
    );
  };

  const updateShift = (id: string, field: keyof WorkDay, val: string) => {
    hasUnsavedChangesRef.current = true;
    setAllRows((prev) =>
      prev.map((d) => (d.id === id ? { ...d, [field]: val } : d)),
    );
  };

  const removeShift = (id: string) => {
    hasUnsavedChangesRef.current = true;
    setAllRows((prev) => prev.filter((d) => d.id !== id));
  };

  const applyGlobalLocation = () => {
    hasUnsavedChangesRef.current = true;
    setAllRows((prev) =>
      prev.map((d) =>
        d.is_active && d.schedule_label === activeLabel
          ? { ...d, location: globalLocation }
          : d,
      ),
    );
  };

  // ── Save current label to Supabase ─────────────────────────────────────────
  const handleSave = async () => {
    if (!user) return;
    setSaving(true);
    setError(null);
    try {
      const active = schedule.filter((d) => d.is_active);

      // Get all existing DB rows for this label
      const { data: existingDb } = await supabase
        .from("work_schedules")
        .select("id")
        .eq("user_id", user.id)
        .eq("schedule_label", activeLabel);

      // Identify rows to delete (those that are in DB but no longer in active UI state)
      const isDbId = (id?: string) => !!(id && id.includes("-"));
      const activeDbIds = active.map((d) => d.id).filter(isDbId);
      const idsToDelete = (existingDb || [])
        .map((r) => r.id)
        .filter((id) => !activeDbIds.includes(id));

      if (idsToDelete.length) {
        const { error: delError } = await supabase
          .from("work_schedules")
          .delete()
          .in("id", idsToDelete);
        if (delError) throw delError;
      }

      if (active.length) {
        const nowIso = new Date().toISOString();
        const buildPayload = (d: WorkDay, includeDateCols: boolean) => ({
          user_id: user.id,
          day_of_week: d.day_of_week,
          ...(includeDateCols
            ? {
                shift_date: d.is_recurring ? null : d.shift_date || null,
                is_recurring: d.is_recurring,
              }
            : {}),
          start_time: d.start_time,
          end_time: d.end_time,
          is_active: true,
          location: d.location || globalLocation || null,
          schedule_label: activeLabel,
          updated_at: nowIso,
        });

        const existingRows = active.filter((d) => isDbId(d.id));
        const newRows = active.filter((d) => !isDbId(d.id));

        const persistRows = async (includeDateCols: boolean) => {
          for (const d of existingRows) {
            const { error: updErr } = await supabase
              .from("work_schedules")
              .update(buildPayload(d, includeDateCols))
              .eq("id", d.id!)
              .eq("user_id", user.id);
            if (updErr) throw updErr;
          }
          if (newRows.length > 0) {
            const { error: insErr } = await supabase
              .from("work_schedules")
              .insert(newRows.map((d) => buildPayload(d, includeDateCols)));
            if (insErr) throw insErr;
          }
        };

        try {
          await persistRows(true);
        } catch (saveErr: any) {
          if (/shift_date|is_recurring|column/i.test(saveErr?.message || "")) {
            if (!activeIsRecurring) {
              throw new Error(
                language === "ar"
                  ? "يرجى تنفيذ ملف الترحيل 07_add_work_schedule_dates.sql في قاعدة البيانات لحفظ التواريخ المحددة."
                  : language === "fr"
                    ? "Veuillez exécuter la migration SQL 07_add_work_schedule_dates.sql pour enregistrer les dates exactes."
                    : "Please run migration 07_add_work_schedule_dates.sql in Supabase to save fixed-date schedules.",
              );
            }
            await persistRows(false);
          } else {
            throw saveErr;
          }
        }
      }
      hasUnsavedChangesRef.current = false;
      setSaved(true);
      setUploadState("idle");
      setAiResult(null);
      setTimeout(() => {
        setSaved(false);
        setShowEditor(false);
      }, 1800);
      await loadSchedule(true);
      await refreshEvents(); // sync virtual events in all views
    } catch (e) {
      const message = getFriendlyErrorMessage(
        e,
        "Could not save work schedule. Please try again.",
      );
      setError(message);
      toast({
        title: "Couldn't save work schedule",
        description: message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  // ── Delete the active schedule tab ─────────────────────────────────────────
  const handleDeleteLabel = async () => {
    if (!user) return;
    setDeleting(true);
    try {
      await supabase
        .from("work_schedules")
        .delete()
        .eq("user_id", user.id)
        .eq("schedule_label", activeLabel);
      const remaining = allRows.filter((r) => r.schedule_label !== activeLabel);
      setAllRows(remaining);
      const remainingLabels = labels.filter((l) => l !== activeLabel);
      if (!remainingLabels.length) remainingLabels.push("Main");
      setLabels(remainingLabels);
      setActiveLabel(remainingLabels[0]);
      setShowEditor(false);
      await refreshEvents();
    } catch (e) {
      const message = getFriendlyErrorMessage(
        e,
        "Could not delete this schedule. Please try again.",
      );
      setError(message);
      toast({
        title: "Couldn't delete schedule",
        description: message,
        variant: "destructive",
      });
    } finally {
      setDeleting(false);
    }
  };

  // ── Delete ALL schedules ───────────────────────────────────────────────────
  const handleDeleteAll = async () => {
    if (!user) return;
    setDeleting(true);
    try {
      await supabase.from("work_schedules").delete().eq("user_id", user.id);
      hasUnsavedChangesRef.current = false;
      setAllRows([]);
      setLabels(["Main"]);
      setActiveLabel("Main");
      setGlobalLocation("");
      setShowEditor(false);
      setUploadState("idle");
      setAiResult(null);
      await refreshEvents(); // sync virtual events in all views
    } catch (e) {
      const message = getFriendlyErrorMessage(
        e,
        "Could not delete schedules. Please try again.",
      );
      setError(message);
      toast({
        title: "Couldn't delete schedules",
        description: message,
        variant: "destructive",
      });
    } finally {
      setDeleting(false);
    }
  };

  // ── Add a new schedule tab ─────────────────────────────────────────────────
  const addScheduleTab = () => {
    const base =
      language === "ar" ? "جدول" : language === "fr" ? "Planning" : "Schedule";
    let n = 2;
    while (labels.includes(`${base} ${n}`)) n++;
    const newLabel = `${base} ${n}`;
    setLabels((prev) => [...prev, newLabel]);
    setActiveLabel(newLabel);
    setShowEditor(true);
  };

  // ── Rename a label ─────────────────────────────────────────────────────────
  const commitRename = async () => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === renamingLabel) {
      setRenamingLabel(null);
      return;
    }
    if (labels.includes(trimmed)) {
      setRenamingLabel(null);
      return;
    } // duplicate
    setAllRows((prev) =>
      prev.map((d) =>
        d.schedule_label === renamingLabel
          ? { ...d, schedule_label: trimmed }
          : d,
      ),
    );
    setLabels((prev) => prev.map((l) => (l === renamingLabel ? trimmed : l)));
    if (activeLabel === renamingLabel) setActiveLabel(trimmed);
    try {
      if (user) {
        const { error } = await supabase
          .from("work_schedules")
          .update({ schedule_label: trimmed })
          .eq("user_id", user.id)
          .eq("schedule_label", renamingLabel!);
        if (error) throw error;
      }
      setRenamingLabel(null);
    } catch (e) {
      const message = getFriendlyErrorMessage(
        e,
        "Could not rename this schedule. Please try again.",
      );
      toast({
        title: "Couldn't rename schedule",
        description: message,
        variant: "destructive",
      });
    }
  };

  // ── Calendar event helpers ─────────────────────────────────────────────────
  const addTodayAsEvent = async () => {
    if (todayShifts.length === 0) return;
    try {
      const todayDate = new Date();
      const year = todayDate.getFullYear();
      const month = String(todayDate.getMonth() + 1).padStart(2, "0");
      const day = String(todayDate.getDate()).padStart(2, "0");
      const dateStr = `${year}-${month}-${day}`;

      for (const shift of todayShifts) {
        await addEvent({
          title:
            language === "ar"
              ? "يوم عمل"
              : language === "fr"
                ? "Journée de travail"
                : "Work Day",
          date: dateStr,
          time: shift.start_time,
          location: shift.location || globalLocation || undefined,
          notes: `${shift.start_time} – ${shift.end_time}`,
          source: "work_schedule",
          is_done: false,
        });
      }
    } catch (e) {
      const message = getFriendlyErrorMessage(
        e,
        "Could not add this work day to your calendar.",
      );
      toast({
        title: "Couldn't add event",
        description: message,
        variant: "destructive",
      });
    }
  };

  const addDateAsEvent = async (dateStr: string, ws: WorkDay) => {
    const wsMins =
      parseInt(ws.start_time.split(":")[0]) * 60 +
      parseInt(ws.start_time.split(":")[1] || "0");
    const conflict = (events || []).find((ev) => {
      if (ev.date !== dateStr || !ev.time || ev.source === "work_schedule")
        return false;
      const evMins =
        parseInt(ev.time.split(":")[0]) * 60 +
        parseInt(ev.time.split(":")[1] || "0");
      return Math.abs(evMins - wsMins) < 60;
    });
    if (conflict) {
      const msg =
        language === "ar"
          ? `⚠️ لديك حدث "${conflict.title}" في نفس الوقت. هل تريد الإضافة؟`
          : language === "fr"
            ? `⚠️ Vous avez "${conflict.title}" à la même heure. Ajouter quand même ?`
            : `⚠️ You have "${conflict.title}" around this time. Add anyway?`;
      if (!window.confirm(msg)) return;
    }
    try {
      await addEvent({
        title:
          language === "ar"
            ? "يوم عمل"
            : language === "fr"
              ? "Journée de travail"
              : "Work Day",
        date: dateStr,
        time: ws.start_time,
        location: ws.location || globalLocation || undefined,
        notes: `${ws.start_time} – ${ws.end_time}`,
        source: "work_schedule",
        is_done: false,
      });
    } catch (e) {
      const message = getFriendlyErrorMessage(
        e,
        "Could not add this work day to your calendar.",
      );
      toast({
        title: "Couldn't add event",
        description: message,
        variant: "destructive",
      });
    }
  };

  // ── AI: apply result to current label ─────────────────────────────────────
  const applyAIResult = (result: AIScheduleResult) => {
    const loc = result.location || "";
    if (loc) setGlobalLocation(loc);
    const shifts = result.shifts || [];
    if (shifts.length > 0) {
      const hasAnyExplicitDate =
        result.schedule_type === "dated" ||
        shifts.some((s) => typeof s.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.date));
      const isRecurringSchedule =
        result.schedule_type === "recurring" && !hasAnyExplicitDate;

      const newRows: WorkDay[] = shifts
        .map((s) => {
          const validDate =
            typeof s.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.date)
              ? s.date
              : null;
          const dow = parseDayOfWeek(s.day_name, validDate || undefined);
          return {
            id: generateId(),
            day_of_week: dow >= 0 ? dow : 0,
            shift_date: isRecurringSchedule ? null : validDate,
            is_recurring: isRecurringSchedule,
            start_time: s.start || "",
            end_time: s.end || "",
            is_active: true,
            location: s.location || loc || globalLocation,
            schedule_label: activeLabel,
          };
        })
        .filter((r) => r.day_of_week >= 0 && r.start_time && r.end_time)
        .sort(
          (a, b) =>
            (a.shift_date || "").localeCompare(b.shift_date || "") ||
            a.day_of_week - b.day_of_week ||
            a.start_time.localeCompare(b.start_time),
        );

      if (newRows.length > 0) {
        hasUnsavedChangesRef.current = true;
        // Replace rows for this label
        setAllRows((prev) => [
          ...prev.filter((r) => r.schedule_label !== activeLabel),
          ...newRows,
        ]);
        toast({
          title:
            language === "ar"
              ? "تم استخراج الجدول بنجاح"
              : language === "fr"
                ? "Planning extrait avec succès"
                : "Schedule extracted",
          description:
            language === "ar"
              ? `تم العثور على ${newRows.length} فترات عمل لـ "${result.person_name_found || searchName}"`
              : language === "fr"
                ? `${newRows.length} créneau(x) trouvé(s) pour "${result.person_name_found || searchName}"`
                : `Found ${newRows.length} shift(s) for "${result.person_name_found || searchName}"`,
        });
      } else {
        toast({
          title:
            language === "ar"
              ? "لم يتم التعرف على أوقات الوردية"
              : language === "fr"
                ? "Horaires de shift non reconnus"
                : "No shift times recognized",
          description:
            language === "ar"
              ? `يرجى التحقق من وضوح الصورة وتحديد الأوقات يدوياً.`
              : language === "fr"
                ? "Impossible de reconnaître les horaires. Veuillez vérifier la netteté de l'image ou les ajouter manuellement."
                : `Could not recognize shift times. Please check image clarity or add manually.`,
          variant: "destructive",
        });
      }
    } else {
      toast({
        title:
          language === "ar"
            ? "لم يتم العثور على ورديات"
            : language === "fr"
              ? "Aucun créneau trouvé"
              : "No shifts found",
        description:
          language === "ar"
            ? `لم يتم العثور على ورديات عمل مسجلة لـ "${result.person_name_found || searchName}" في هذا الجدول.`
            : language === "fr"
              ? `Aucun shift trouvé pour "${result.person_name_found || searchName}" dans ce planning.`
              : `No work shifts found for "${result.person_name_found || searchName}" in this schedule.`,
        variant: "destructive",
      });
    }
    setShowEditor(true);
  };

  // ── Analyze file ───────────────────────────────────────────────────────────
  const analyzeFile = async (file: File) => {
    isAnalyzingRef.current = true;
    setUploadState("analyzing");
    setUploadError("");
    setAiResult(null);
    try {
      await withAsyncDiagnostics(
        "WorkSchedule",
        "Analyze schedule image",
        async () => {
          const backendUrl =
            import.meta.env.VITE_BACKEND_API ||
            "http://localhost:4040";
          const formData = new FormData();

          // 1. Client-side image pre-compression (crucial for mobile/iPhone cameras)
          let fileToUpload: File | Blob = file;
          const isImageFile =
            file.type.startsWith("image/") ||
            /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || "");
          if (isImageFile) {
            try {
              const compressedBlob = await compressImage(file, 2.0, 2048, 2048, 0.9, "image/jpeg");
              const safeName = (file.name || "schedule").replace(/\.[^/.]+$/, "") + ".jpg";
              fileToUpload = new File([compressedBlob], safeName, { type: "image/jpeg" });
            } catch (compressErr) {
              devLog("WorkSchedule", "Image pre-compression fallback to original", compressErr);
            }
          }
          formData.append("image", fileToUpload);
          formData.append("userName", searchName);
          formData.append("userEmail", user?.email || "");
          formData.append("userId", user?.id || "");
          formData.append("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
          formData.append("clientDate", toLocalDateStr());

          const headers: Record<string, string> = {};
          const { data } = await supabase.auth.getSession();
          const token = data?.session?.access_token;
          if (token) headers["Authorization"] = `Bearer ${token}`;

          // WebKit/Safari header safety: Encode URI so non-ISO-8859-1 characters (Arabic, accents) never throw TypeError
          if (searchName) {
            headers["X-User-Name"] = encodeURIComponent(searchName);
          }
          if (user?.email) {
            headers["X-User-Email"] = encodeURIComponent(user.email);
          }
          if (user?.id) {
            headers["x-user-id"] = user.id;
          }

          const r = await fetch(`${backendUrl}/analyze-schedule`, {
            method: "POST",
            headers,
            body: formData,
          });

          if (r.ok) {
            const result: AIScheduleResult = await r.json();
            console.log("message", result);
            // Update totalUsage directly from the API response
            const parsedUsage =
              typeof result.total_usage === "number"
                ? result.total_usage
                : typeof result.total_usage === "string"
                  ? Number(result.total_usage)
                  : NaN;
            if (Number.isFinite(parsedUsage)) {
              setTotalUsage(parsedUsage);
            }
            setAiResult(result);
            applyAIResult(result);
            setUploadState("review");
            return;
          }

          const errBody = await r.json().catch(() => ({}));
          if (r.status === 404) {
            throw new Error(
              errBody.error || `"${searchName}" was not found in this schedule`,
            );
          }
          throw new Error(errBody.error || "Server error while analyzing schedule");
        },
        {
          method: "POST",
          context: { searchName, userId: user?.id || "" },
          timeoutMs: 90000,
        },
      );
    } catch (e) {
      const message = getFriendlyErrorMessage(e, "Failed to analyze schedule file");
      setUploadError(message);
      toast({
        title: "Couldn't analyze schedule",
        description: message,
        variant: "destructive",
      });
      setUploadState("error");
    } finally {
      isAnalyzingRef.current = false;
    }
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) analyzeFile(f);
    e.target.value = "";
  };

  if (storeLoading) return <WorkScheduleSkeleton count={5} />;

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="relative">
      {/* ── Floating Upload FAB — shows/hides on scroll like Home page ─────────── */}
      <motion.div
        className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+80px)] z-40 pointer-events-none"
        animate={(fabVisible || showNamePrompt || uploadState === "analyzing") ? { y: 0, opacity: 1 } : { y: 48, opacity: 0 }}
        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="mx-auto flex w-full max-w-md justify-end overflow-visible px-4 md:px-6 pointer-events-auto">
          <div className="flex flex-col items-end gap-[12px]">
        {/* Name prompt (Centered Modal) */}
        <AnimatePresence>
          {showNamePrompt && (
            <>
              <motion.div
                key="name-prompt-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowNamePrompt(false)}
                className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm pointer-events-auto"
              />
              <motion.div
                key="name-prompt-modal"
                initial={{ opacity: 0, scale: 0.95, y: "calc(-50% + 20px)", x: "-50%" }}
                animate={{ opacity: 1, scale: 1, y: "-50%", x: "-50%" }}
                exit={{ opacity: 0, scale: 0.95, y: "calc(-50% + 20px)", x: "-50%" }}
                className="fixed top-1/2 left-1/2 z-50 bg-background/98 backdrop-blur-xl border border-border rounded-2xl shadow-2xl p-5 w-11/12 max-w-[340px] space-y-4 pointer-events-auto"
              >
                <div
                  className={`flex items-center justify-between ${isRTL ? "flex-row-reverse" : ""}`}
                >
                  <p className="text-base font-semibold text-foreground">
                    {language === "ar"
                      ? "اسمك في الجدول"
                      : language === "fr"
                        ? "Votre nom dans le planning"
                        : "Your name in the schedule"}
                  </p>
                  <button
                    onClick={() => setShowNamePrompt(false)}
                    className="text-muted-foreground hover:text-foreground p-1 rounded-full hover:bg-secondary/50 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <input
                  type="text"
                  value={scheduleNameOverride}
                  onChange={(e) => setScheduleNameOverride(e.target.value)}
                  placeholder={
                    displayName ||
                    (language === "ar"
                      ? "مثال: روسانا بياجيوتي"
                      : "e.g. Rossana Biagiotti")
                  }
                  className="w-full px-4 py-3 rounded-xl bg-secondary/40 border border-border text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:border-primary/50 transition-colors"
                  autoFocus
                  dir={isRTL ? "rtl" : "ltr"}
                />
                <p className="text-xs text-muted-foreground/80">
                  {scheduleNameOverride.trim()
                    ? language === "ar"
                      ? `سيبحث عن: "${scheduleNameOverride.trim()}"`
                      : language === "fr"
                        ? `Recherche de : "${scheduleNameOverride.trim()}"`
                        : `Will search for: "${scheduleNameOverride.trim()}"`
                    : displayName
                      ? language === "ar"
                        ? `سيستخدم: "${displayName}"`
                        : language === "fr"
                          ? `Nom du compte : "${displayName}"`
                          : `Using account name: "${displayName}"`
                      : language === "ar"
                        ? "أدخل اسمك أعلاه"
                        : language === "fr"
                          ? "Entrez votre nom ci-dessus"
                          : "Enter your name above"}
                </p>
                <button
                  onClick={() => {
                    setShowNamePrompt(false);
                    fileInputRef.current?.click();
                  }}
                  className="w-full py-3 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 active:scale-[0.98] transition-all"
                >
                  {language === "ar"
                    ? "اختر ملفاً"
                    : language === "fr"
                      ? "Choisir un fichier"
                      : "Choose File"}
                </button>
              </motion.div>
            </>
          )}
        </AnimatePresence>

        {/* AI status feedback */}
        <AnimatePresence>
          {uploadState === "analyzing" && (
            <motion.div
              key="analyzing"
              initial={{ opacity: 0, y: 10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              className="bg-background/95 backdrop-blur-xl border border-border rounded-2xl px-4 py-3 shadow-2xl flex items-center gap-3 max-w-[260px]"
            >
              <Loader2 className="w-4 h-4 text-primary animate-spin shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">
                  {language === "ar"
                    ? "جاري التحليل..."
                    : language === "fr"
                      ? "Analyse..."
                      : "Analyzing..."}
                </p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {language === "ar"
                    ? `يبحث عن "${searchName}"`
                    : language === "fr"
                      ? `Recherche de "${searchName}"`
                      : `Searching for "${searchName}"`}
                </p>
              </div>
            </motion.div>
          )}

          {uploadState === "review" && aiResult && (
            <motion.div
              key="review"
              initial={{ opacity: 0, y: 10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              className="bg-background/95 backdrop-blur-xl border border-emerald-500/30 rounded-2xl px-4 py-3 shadow-2xl max-w-[280px]"
            >
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                <p className="text-sm font-semibold text-emerald-400 flex-1">
                  {language === "ar"
                    ? `✓ تم العثور على "${aiResult.person_name_found || searchName}"`
                    : language === "fr"
                      ? `✓ Trouvé : "${aiResult.person_name_found || searchName}"`
                      : `✓ Found "${aiResult.person_name_found || searchName}"`}
                  <span className="text-[10px] text-emerald-300/60 ml-1">
                    → {activeLabel}
                  </span>
                </p>
                <button
                  onClick={() => setUploadState("idle")}
                  className="text-muted-foreground hover:text-foreground shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </motion.div>
          )}

          {uploadState === "error" && (
            <motion.div
              key="error"
              initial={{ opacity: 0, y: 10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              className="bg-background/95 backdrop-blur-xl border border-destructive/30 rounded-2xl px-4 py-3 shadow-2xl flex items-center gap-3 max-w-[260px]"
            >
              <AlertCircle className="w-4 h-4 text-destructive shrink-0" />
              <p className="text-xs text-destructive flex-1 line-clamp-2">
                {uploadError}
              </p>
              <button
                onClick={() => setUploadState("idle")}
                className="text-muted-foreground hover:text-foreground shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
            </AnimatePresence>

            {/* Upload FAB button — styled to match Home page */}
            <motion.button
              onClick={() => setShowNamePrompt(true)}
              disabled={uploadState === "analyzing"}
              className="w-14 h-14 rounded-full flex items-center justify-center transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-50
                bg-blue-600 text-white shadow-[0_8px_24px_rgba(37,99,235,0.32),0_2px_8px_rgba(0,0,0,0.1)]
                dark:bg-blue-500 dark:shadow-[0_0_0_1px_rgba(99,179,237,0.2),0_8px_28px_rgba(59,130,246,0.45),0_2px_10px_rgba(0,0,0,0.3)]"
              whileHover={{ y: -2, scale: 1.06 }}
              whileTap={{ scale: 0.93 }}
            >
              {uploadState === "analyzing" ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Upload className="w-6 h-6" />
              )}
            </motion.button>
          </div>
        </div>
      </motion.div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf,.pdf,.xlsx,.xls,.csv,text/csv"
        className="hidden"
        onChange={handleFileInput}
      />

      <div className={`px-4 pb-32 space-y-4 pt-2 ${isRTL ? "dir-rtl" : ""}`}>
        {/* ── Today Card ──────────────────────────────────────────────────────── */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl border border-border bg-card overflow-hidden"
        >
          <div className="p-4">
            <div
              className={`flex items-center gap-3 mb-3 ${isRTL ? "flex-row-reverse" : ""}`}
            >
              <div className="h-9 w-9 rounded-xl bg-blue-500/10 flex items-center justify-center shrink-0">
                <Briefcase className="w-4 h-4 text-blue-400" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">
                  {DAY_NAMES[today]} ·{" "}
                  {new Date().toLocaleDateString(
                    language === "ar"
                      ? "ar-SA"
                      : language === "fr"
                        ? "fr-FR"
                        : "en-US",
                    { month: "short", day: "numeric" },
                  )}
                </p>
                <p className="text-sm font-semibold text-foreground">
                  {todayShifts.length > 0
                    ? language === "ar"
                      ? "ساعات العمل اليوم"
                      : language === "fr"
                        ? "Horaires du jour"
                        : "Today's work hours"
                    : language === "ar"
                      ? "لا يوجد عمل اليوم"
                      : language === "fr"
                        ? "Pas de travail aujourd'hui"
                        : "No work today"}
                </p>
              </div>
              {todayShifts.length > 0 && (
                <button
                  onClick={addTodayAsEvent}
                  className="shrink-0 px-3 py-1.5 rounded-xl bg-blue-500/10 text-blue-400 text-xs font-semibold hover:bg-blue-500/20 transition-colors"
                >
                  +{" "}
                  {language === "ar"
                    ? "إضافة"
                    : language === "fr"
                      ? "Ajouter"
                      : "Add"}
                </button>
              )}
            </div>

            {loading ? (
              <div className="flex items-center gap-2 py-1">
                <Loader2 className="w-4 h-4 text-muted-foreground animate-spin" />
                <span className="text-sm text-muted-foreground">
                  {language === "ar"
                    ? "جاري التحميل..."
                    : language === "fr"
                      ? "Chargement..."
                      : "Loading..."}
                </span>
              </div>
            ) : todayShifts.length > 0 ? (
              <div className="space-y-3">
                {todayShifts.map((shift, index) => (
                  <div key={shift.id || index} className="space-y-1">
                    <div
                      className={`flex items-center gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
                    >
                      <Clock className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="text-xl font-bold text-foreground tracking-tight">
                        {shift.start_time} – {shift.end_time}
                        {shift.end_time < shift.start_time && (
                          <span className="ml-1.5 text-xs font-semibold text-blue-400 align-middle">
                            (+1)
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground ml-auto">
                        {shift.schedule_label}
                      </span>
                    </div>
                    {(shift.location || globalLocation) && (
                      <div
                        className={`flex items-center gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
                      >
                        <MapPin className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span className="text-sm text-muted-foreground">
                          {shift.location || globalLocation}
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">
                  {language === "ar"
                    ? "لا يوجد جدول عمل لليوم"
                    : language === "fr"
                      ? "Pas d'horaire défini"
                      : "No schedule defined for today"}
                </p>
                {nextDatedShift?.shift_date && (
                  <p className="text-xs text-blue-400/90 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {language === "ar"
                        ? `أقرب وردية مجدولة: ${fmtDate(nextDatedShift.shift_date, language, true)}`
                        : language === "fr"
                          ? `Prochain shift planifié : ${fmtDate(nextDatedShift.shift_date, language, true)}`
                          : `Next scheduled shift: ${fmtDate(nextDatedShift.shift_date, language, true)}`}
                    </span>
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Weekly strip — shows active shifts falling in THIS current week */}
          {allRows.some(
            (s) => s.is_active && isRowOnDate(s, currentWeekIsoByDow[s.day_of_week] || "", s.day_of_week),
          ) && (
            <div className="px-4 pb-4">
              <div className="flex gap-1.5">
                {[0, 1, 2, 3, 4, 5, 6].map((dow) => {
                  const dateIso = currentWeekIsoByDow[dow] || "";
                  const dayShifts = allRows.filter(
                    (s) => s.is_active && isRowOnDate(s, dateIso, dow),
                  );
                  const firstShift = dayShifts[0];
                  const hasMore = dayShifts.length > 1;
                  return (
                    <div
                      key={dow}
                      className={`flex-1 rounded-xl py-2 flex flex-col items-center gap-0.5 transition-all ${
                        firstShift
                          ? dow === today
                            ? "bg-blue-500 text-white"
                            : "bg-blue-500/15 text-blue-400"
                          : "bg-secondary/30 text-muted-foreground/40"
                      }`}
                    >
                      <span className="text-[10px] font-bold">
                        {DAY_SHORT[dow]}
                      </span>
                      {firstShift && (
                        <span className="text-[9px] opacity-80">
                          {firstShift.start_time.slice(0, 5)}
                          {hasMore ? "+" : ""}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </motion.div>

        {/* ── Schedule Editor ──────────────────────────────────────────────────── */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="rounded-2xl border border-border bg-card overflow-hidden"
        >
          {/* Header */}
          <button
            onClick={() => setShowEditor((p) => !p)}
            className={`w-full flex items-center justify-between p-4 hover:bg-secondary/20 transition-colors ${isRTL ? "flex-row-reverse" : ""}`}
          >
            <div
              className={`flex items-center gap-3 ${isRTL ? "flex-row-reverse" : ""}`}
            >
              <div className="h-8 w-8 rounded-xl bg-secondary flex items-center justify-center">
                <Clock className="w-4 h-4 text-muted-foreground" />
              </div>
              <div>
                <span className="text-sm font-semibold text-foreground">
                  {language === "ar"
                    ? "تعديل جداول العمل"
                    : language === "fr"
                      ? "Gérer les plannings"
                      : "Work Schedules"}
                </span>
                <p className="text-[11px] text-muted-foreground">
                  {labels.length}{" "}
                  {language === "ar"
                    ? "جداول"
                    : language === "fr"
                      ? "plannings"
                      : "schedules"}{" "}
                  · {allRows.filter((d) => d.is_active).length}{" "}
                  {language === "ar"
                    ? "أيام"
                    : language === "fr"
                      ? "jours"
                      : "days"}
                </p>
              </div>
            </div>
            {showEditor ? (
              <ChevronUp className="w-4 h-4 text-muted-foreground" />
            ) : (
              <ChevronDown className="w-4 h-4 text-muted-foreground" />
            )}
          </button>

          <AnimatePresence>
            {showEditor && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="px-4 pb-4 space-y-4 border-t border-border pt-4">
                  {/* ── Schedule tabs ──────────────────────────────────────── */}
                  <div
                    className={`flex items-center gap-1.5 overflow-x-auto pb-0.5 ${isRTL ? "flex-row-reverse" : ""}`}
                  >
                    {labels.map((label) => (
                      <div key={label} className="flex-shrink-0">
                        {renamingLabel === label ? (
                          <input
                            autoFocus
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onBlur={commitRename}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitRename();
                              if (e.key === "Escape") setRenamingLabel(null);
                            }}
                            className="w-28 px-2 py-1 rounded-xl bg-primary/10 border border-primary/40 text-xs font-semibold text-foreground outline-none"
                          />
                        ) : (
                          <button
                            onClick={() => setActiveLabel(label)}
                            onDoubleClick={() => {
                              setRenamingLabel(label);
                              setRenameValue(label);
                            }}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap ${
                              activeLabel === label
                                ? "bg-blue-500 text-white"
                                : "bg-secondary/50 text-muted-foreground hover:bg-secondary"
                            }`}
                          >
                            {label}
                            {activeLabel === label &&
                              allRows.filter(
                                (r) =>
                                  r.schedule_label === label && r.is_active,
                              ).length > 0 && (
                                <span className="text-[9px] opacity-70">
                                  {
                                    allRows.filter(
                                      (r) =>
                                        r.schedule_label === label &&
                                        r.is_active,
                                    ).length
                                  }
                                  d
                                </span>
                              )}
                          </button>
                        )}
                      </div>
                    ))}
                    {/* Add schedule button */}
                    <button
                      onClick={addScheduleTab}
                      className="flex-shrink-0 h-7 w-7 rounded-xl bg-secondary/50 hover:bg-secondary flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                      title={
                        language === "ar"
                          ? "إضافة جدول جديد"
                          : language === "fr"
                            ? "Ajouter un planning"
                            : "Add schedule"
                      }
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Tab subtitle with rename hint + delete tab */}
                  <div
                    className={`flex items-center justify-between -mt-1 ${isRTL ? "flex-row-reverse" : ""}`}
                  >
                    <p className="text-[10px] text-muted-foreground/50">
                      {language === "ar"
                        ? "انقر مرتين على اسم الجدول لتغييره"
                        : language === "fr"
                          ? "Double-cliquer pour renommer"
                          : "Double-tap tab name to rename"}
                    </p>
                    {labels.length > 1 && (
                      <button
                        onClick={handleDeleteLabel}
                        disabled={deleting}
                        className="text-[10px] text-destructive/60 hover:text-destructive transition-colors flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        {language === "ar"
                          ? "حذف هذا الجدول"
                          : language === "fr"
                            ? "Supprimer ce planning"
                            : "Delete this tab"}
                      </button>
                    )}
                  </div>

                  {/* Global location */}
                  <div className="space-y-1.5">
                    <label
                      className={`text-xs font-medium text-muted-foreground flex items-center gap-1.5 ${isRTL ? "flex-row-reverse" : ""}`}
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      {language === "ar"
                        ? "موقع العمل"
                        : language === "fr"
                          ? "Lieu de travail"
                          : "Work location"}
                    </label>
                    <div
                      className={`flex gap-2 ${isRTL ? "flex-row-reverse" : ""}`}
                    >
                      <input
                        type="text"
                        value={globalLocation}
                        onChange={(e) => setGlobalLocation(e.target.value)}
                        placeholder={
                          language === "ar"
                            ? "المكتب، المستشفى..."
                            : language === "fr"
                              ? "Bureau, hôpital..."
                              : "Office, hospital..."
                        }
                        className="flex-1 px-3 py-2.5 rounded-xl bg-secondary/40 border border-border text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:border-primary/50 transition-colors"
                      />
                      <button
                        onClick={applyGlobalLocation}
                        className="px-3 py-2.5 rounded-xl bg-secondary text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
                      >
                        {language === "ar"
                          ? "للكل"
                          : language === "fr"
                            ? "Tous"
                            : "Apply all"}
                      </button>
                    </div>
                  </div>

                  {/* Schedule mode: Fixed dates vs Recurring weekly (requires explicit user confirmation) */}
                  {activeDays.length > 0 && (
                    <div
                      className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border ${
                        activeIsRecurring
                          ? "bg-blue-500/10 border-blue-500/25"
                          : "bg-secondary/35 border-border"
                      } ${isRTL ? "flex-row-reverse" : ""}`}
                    >
                      <div className={`flex items-center gap-2 min-w-0 ${isRTL ? "flex-row-reverse text-right" : ""}`}>
                        {activeIsRecurring ? (
                          <Repeat className="w-4 h-4 text-blue-400 shrink-0" />
                        ) : (
                          <Calendar className="w-4 h-4 text-blue-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-foreground">
                            {activeIsRecurring
                              ? language === "ar"
                                ? "يتكرر أسبوعياً"
                                : language === "fr"
                                  ? "Récurrent chaque semaine"
                                  : "Repeats weekly"
                              : language === "ar"
                                ? "تواريخ محددة (بدون تكرار)"
                                : language === "fr"
                                  ? "Dates fixes (non récurrent)"
                                  : "Fixed dates (non-recurring)"}
                          </p>
                          {!activeIsRecurring && (() => {
                            const dated = activeDays
                              .map((d) => d.shift_date)
                              .filter((v): v is string => !!v)
                              .sort();
                            if (!dated.length) return null;
                            const first = dated[0];
                            const last = dated[dated.length - 1];
                            return (
                              <p className="text-[11px] text-muted-foreground truncate">
                                {first === last
                                  ? fmtDate(first, language, true)
                                  : `${fmtDate(first, language, true)} → ${fmtDate(last, language, true)}`}
                              </p>
                            );
                          })()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleActiveRecurrence(!activeIsRecurring)}
                        className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                          activeIsRecurring
                            ? "bg-blue-500 text-white hover:bg-blue-600"
                            : "bg-secondary text-foreground hover:bg-secondary/80"
                        }`}
                      >
                        {activeIsRecurring
                          ? language === "ar"
                            ? "إيقاف التكرار"
                            : language === "fr"
                              ? "Dates fixes"
                              : "Set fixed"
                          : language === "ar"
                            ? "تكرار أسبوعي"
                            : language === "fr"
                              ? "Répéter / sem."
                              : "Repeat weekly"}
                      </button>
                    </div>
                  )}

                  {/* Day chips */}
                  <div className="flex gap-1.5 flex-wrap">
                    {[0, 1, 2, 3, 4, 5, 6].map((dow) => {
                      const active = !!allRows.find(
                        (d) =>
                          d.day_of_week === dow &&
                          d.is_active &&
                          d.schedule_label === activeLabel,
                      );
                      return (
                        <motion.button
                          key={dow}
                          whileTap={{ scale: 0.93 }}
                          onClick={() => toggleDay(dow)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                            active
                              ? "bg-blue-500 text-white"
                              : "bg-secondary/50 text-muted-foreground hover:bg-secondary"
                          }`}
                        >
                          {DAY_SHORT[dow]}
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Preview strip for active label */}
                  {activeDays.length > 0 && (
                    <div className="flex gap-1.5">
                      {[0, 1, 2, 3, 4, 5, 6].map((dow) => {
                        const dayShifts = allRows.filter(
                          (s) =>
                            s.day_of_week === dow &&
                            s.is_active &&
                            s.schedule_label === activeLabel,
                        );
                        const firstShift = dayShifts[0];
                        const hasMore = dayShifts.length > 1;
                        return (
                          <div
                            key={dow}
                            className={`flex-1 rounded-xl py-2 flex flex-col items-center gap-0.5 transition-all ${
                              firstShift
                                ? dow === today
                                  ? "bg-blue-500 text-white"
                                  : "bg-blue-500/15 text-blue-400"
                                : "bg-secondary/30 text-muted-foreground/40"
                            }`}
                          >
                            <span className="text-[10px] font-bold">
                              {DAY_SHORT[dow]}
                            </span>
                            {firstShift && (
                              <span className="text-[9px] opacity-80">
                                {firstShift.start_time.slice(0, 5)}
                                {hasMore ? "+" : ""}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Per-day time rows */}
                  <AnimatePresence>
                    {activeDays.length === 0 ? (
                      <p className="text-xs text-muted-foreground text-center py-2">
                        {language === "ar"
                          ? "لا توجد أيام — اختر يوماً أعلاه"
                          : language === "fr"
                            ? "Aucun jour — appuyez sur un jour ci-dessus"
                            : "No days — tap a day above"}
                      </p>
                    ) : (
                      <div className="space-y-4">
                        {(() => {
                          const groupMap = new Map<
                            string,
                            { key: string; dow: number; shiftDate: string | null; shifts: WorkDay[] }
                          >();
                          for (const d of activeDays) {
                            const hasDate = !activeIsRecurring && !!d.shift_date;
                            const key = hasDate ? `date-${d.shift_date}` : `dow-${d.day_of_week}`;
                            const existing = groupMap.get(key);
                            if (existing) {
                              existing.shifts.push(d);
                            } else {
                              groupMap.set(key, {
                                key,
                                dow: d.day_of_week,
                                shiftDate: hasDate ? d.shift_date! : null,
                                shifts: [d],
                              });
                            }
                          }
                          const groups = Array.from(groupMap.values()).sort((a, b) => {
                            if (a.shiftDate && b.shiftDate) {
                              return a.shiftDate.localeCompare(b.shiftDate);
                            }
                            if (a.shiftDate) return -1;
                            if (b.shiftDate) return 1;
                            return a.dow - b.dow;
                          });

                          return groups.map(({ key, dow, shiftDate, shifts: shiftsForDay }) => (
                              <motion.div
                                key={key}
                                initial={{ opacity: 0, y: -4 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="space-y-2.5 p-3 rounded-2xl border border-border/80 bg-secondary/10"
                              >
                                <div
                                  className={`flex items-center justify-between border-b border-border/40 pb-2 ${isRTL ? "flex-row-reverse" : ""}`}
                                >
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs font-bold text-foreground">
                                      {DAY_NAMES[dow]}
                                    </span>
                                    {shiftDate && (
                                      <span className="text-[11px] font-medium text-blue-400">
                                        · {fmtDate(shiftDate, language, true)}
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    onClick={() => addShift(dow, shiftDate)}
                                    className="flex items-center gap-1 text-[11px] font-semibold text-primary hover:text-primary/80 transition-colors"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                    {language === "ar"
                                      ? "إضافة فترة"
                                      : language === "fr"
                                        ? "Ajouter shift"
                                        : "Add shift"}
                                  </button>
                                </div>

                                <div className="space-y-3 pt-1">
                                  {shiftsForDay.map((day) => (
                                    <div key={day.id} className="space-y-1.5">
                                      <div
                                        className={`flex items-center gap-2 p-2 rounded-xl bg-background border border-border/70 ${isRTL ? "flex-row-reverse" : ""}`}
                                      >
                                        <Clock className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                                        <input
                                          type="time"
                                          value={day.start_time}
                                          onChange={(e) =>
                                            updateShift(
                                              day.id!,
                                              "start_time",
                                              e.target.value,
                                            )
                                          }
                                          className="flex-1 min-w-0 bg-transparent text-sm text-foreground outline-none [color-scheme:dark]"
                                        />
                                        <span className="text-muted-foreground text-xs">
                                          →
                                        </span>
                                        <input
                                          type="time"
                                          value={day.end_time}
                                          onChange={(e) =>
                                            updateShift(
                                              day.id!,
                                              "end_time",
                                              e.target.value,
                                            )
                                          }
                                          className="flex-1 min-w-0 bg-transparent text-sm text-foreground outline-none [color-scheme:dark]"
                                        />
                                        {day.start_time && day.end_time && day.end_time < day.start_time && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-blue-500/15 text-blue-400 shrink-0">
                                            +1
                                          </span>
                                        )}
                                        <button
                                          onClick={() => removeShift(day.id!)}
                                          className="p-1 rounded-lg hover:bg-destructive/20 text-muted-foreground hover:text-destructive transition-colors"
                                        >
                                          <X className="w-3 h-3" />
                                        </button>
                                      </div>

                                      <div
                                        className={`flex items-center gap-2 px-2 ${isRTL ? "flex-row-reverse" : ""}`}
                                      >
                                        <MapPin className="w-3 h-3 text-muted-foreground shrink-0" />
                                        <input
                                          type="text"
                                          value={day.location ?? ""}
                                          onChange={(e) =>
                                            updateShift(
                                              day.id!,
                                              "location",
                                              e.target.value,
                                            )
                                          }
                                          placeholder={
                                            globalLocation ||
                                            (language === "ar"
                                              ? "الموقع..."
                                              : language === "fr"
                                                ? "Lieu..."
                                                : "Location...")
                                          }
                                          className="flex-1 bg-transparent text-xs text-muted-foreground placeholder:text-muted-foreground/30 outline-none border-b border-border/50 pb-1 focus:border-primary/50 transition-colors"
                                        />
                                      </div>
                                    </div>
                                  ))}
                                </div>

                                <div
                                  className={`flex items-center gap-1.5 pt-1.5 flex-wrap ${isRTL ? "flex-row-reverse" : ""}`}
                                >
                                  {(shiftDate && !activeIsRecurring
                                    ? [shiftDate]
                                    : nextDatesForDow(dow, 3)
                                  ).map((dateStr) => (
                                    <button
                                      key={dateStr}
                                      onClick={async () => {
                                        for (const shift of shiftsForDay) {
                                          await addDateAsEvent(dateStr, shift);
                                        }
                                      }}
                                      className="flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-400 font-medium hover:bg-blue-500/20 transition-colors"
                                    >
                                      <CalendarPlus className="w-2.5 h-2.5" />
                                      {fmtDate(dateStr, language, !activeIsRecurring)}
                                    </button>
                                  ))}
                                </div>
                              </motion.div>
                          ));
                        })()}
                      </div>
                    )}
                  </AnimatePresence>

                  {error && (
                    <p className="text-xs text-destructive flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {error}
                    </p>
                  )}

                  {/* Save + Delete row */}
                  <div className="flex gap-2">
                    <motion.button
                      whileHover={{ scale: 1.01 }}
                      whileTap={{ scale: 0.99 }}
                      onClick={handleSave}
                      disabled={saving}
                      className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold transition-all disabled:opacity-50 ${
                        saved
                          ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                          : "bg-blue-500/15 text-blue-400 border border-blue-500/30 hover:bg-blue-500/25"
                      }`}
                    >
                      {saving ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : saved ? (
                        <>
                          <Check className="w-4 h-4" />
                          <span>
                            {language === "ar"
                              ? "تم الحفظ!"
                              : language === "fr"
                                ? "Sauvegardé !"
                                : "Saved!"}
                          </span>
                        </>
                      ) : (
                        <>
                          <Save className="w-4 h-4" />
                          <span>
                            {language === "ar"
                              ? "حفظ"
                              : language === "fr"
                                ? "Sauvegarder"
                                : "Save"}
                          </span>
                        </>
                      )}
                    </motion.button>

                    {allRows.filter((d) => d.is_active).length > 0 && (
                      <motion.button
                        whileHover={{ scale: 1.01 }}
                        whileTap={{ scale: 0.99 }}
                        onClick={handleDeleteAll}
                        disabled={deleting}
                        className="px-4 py-3 rounded-xl bg-destructive/10 text-destructive border border-destructive/20 hover:bg-destructive/20 transition-all text-sm font-semibold flex items-center gap-2"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span className="hidden sm:inline">
                          {language === "ar"
                            ? "حذف الكل"
                            : language === "fr"
                              ? "Tout supprimer"
                              : "Delete all"}
                        </span>
                      </motion.button>
                    )}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </div>
    </div>
  );
}
