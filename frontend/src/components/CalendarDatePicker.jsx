import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import {
  calendarDateToISO,
  getCalendarDays,
  isCalendarDateSelectable,
  parseCalendarDate,
} from "./calendarDateUtils.js";

function getTodayISO() {
  return calendarDateToISO(new Date());
}

function monthStart(date, offset = 0) {
  return new Date(date.getFullYear(), date.getMonth() + offset, 1);
}

function isMonthSelectable(date, minDate, maxDate) {
  const firstDay = calendarDateToISO(monthStart(date));
  const lastDay = calendarDateToISO(
    new Date(date.getFullYear(), date.getMonth() + 1, 0),
  );
  return (!minDate || lastDay >= minDate) && (!maxDate || firstDay <= maxDate);
}

export default function CalendarDatePicker({
  value,
  onChange,
  locale,
  label,
  minDate,
  maxDate,
  monthLabel,
  yearLabel,
  previousMonthLabel,
  nextMonthLabel,
  todayLabel,
  confirmLabel,
  clearLabel,
  confirmSelection = false,
  open,
  onOpenChange,
}) {
  const id = useId();
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const [draftValue, setDraftValue] = useState(value || "");
  const setIsOpen = (nextOpen) => {
    const resolvedOpen =
      typeof nextOpen === "function" ? nextOpen(isOpen) : nextOpen;
    if (open === undefined) setInternalOpen(resolvedOpen);
    onOpenChange?.(resolvedOpen);
  };
  const [viewDate, setViewDate] = useState(() => new Date());
  const [placement, setPlacement] = useState("bottom");
  const resolvedLocale = locale === "kh" ? "km-KH-u-nu-khmr" : "en-GB";
  const selectedDate = parseCalendarDate(value);
  const today = parseCalendarDate(getTodayISO());
  const todayISO = calendarDateToISO(today);
  const displayedYear = viewDate.getFullYear();
  const displayedMonth = viewDate.getMonth();
  const currentYear = today.getFullYear();
  const minYear =
    parseCalendarDate(minDate)?.getFullYear() ?? currentYear - 120;
  const maxYear = parseCalendarDate(maxDate)?.getFullYear() ?? currentYear + 20;
  const firstYear = Math.min(
    minYear,
    displayedYear,
    selectedDate?.getFullYear() ?? minYear,
  );
  const lastYear = Math.max(
    maxYear,
    displayedYear,
    selectedDate?.getFullYear() ?? maxYear,
  );
  const years = Array.from(
    { length: lastYear - firstYear + 1 },
    (_, index) => firstYear + index,
  );
  const months = Array.from({ length: 12 }, (_, month) => ({
    month,
    name: new Intl.DateTimeFormat(resolvedLocale, {
      month: "long",
    }).format(new Date(2024, month, 1)),
  }));
  const weekdays = Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(resolvedLocale, { weekday: "short" }).format(
      new Date(2023, 0, index + 1),
    ),
  );
  const days = getCalendarDays(viewDate);
  const numberFormat = new Intl.NumberFormat(resolvedLocale);
  const yearFormat = new Intl.NumberFormat(resolvedLocale, {
    useGrouping: false,
  });
  const fullDateFormat = new Intl.DateTimeFormat(resolvedLocale, {
    dateStyle: "full",
  });

  useEffect(() => {
    if (!isOpen) return;
    setDraftValue(value || "");
    setViewDate(
      selectedDate ||
        parseCalendarDate(minDate) ||
        parseCalendarDate(maxDate) ||
        today,
    );
  }, [isOpen, value, minDate, maxDate]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const closeOnOutsidePointer = (event) => {
      if (!containerRef.current?.contains(event.target)) setIsOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== "Escape") return;
      setIsOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return undefined;

    const updatePlacement = () => {
      const triggerRect = triggerRef.current?.getBoundingClientRect();
      const popoverRect = popoverRef.current?.getBoundingClientRect();
      if (!triggerRect || !popoverRect) return;

      const spaceAbove = triggerRect.top;
      const spaceBelow = window.innerHeight - triggerRect.bottom;
      setPlacement(
        spaceBelow < popoverRect.height + 12 && spaceAbove > spaceBelow
          ? "top"
          : "bottom",
      );
    };

    updatePlacement();
    window.addEventListener("resize", updatePlacement);
    window.addEventListener("scroll", updatePlacement, true);
    return () => {
      window.removeEventListener("resize", updatePlacement);
      window.removeEventListener("scroll", updatePlacement, true);
    };
  }, [isOpen]);

  const toggleCalendar = () => {
    if (!isOpen) {
      setViewDate(
        selectedDate ||
          parseCalendarDate(minDate) ||
          parseCalendarDate(maxDate) ||
          today,
      );
    }
    setIsOpen((open) => !open);
  };

  const chooseDate = (date) => {
    const nextValue = date ? calendarDateToISO(date) : "";
    if (nextValue && !isCalendarDateSelectable(nextValue, minDate, maxDate)) {
      return;
    }
    if (confirmSelection) {
      setDraftValue(nextValue);
      return;
    }
    onChange(nextValue);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const confirmDate = () => {
    if (
      !draftValue ||
      !isCalendarDateSelectable(draftValue, minDate, maxDate)
    ) {
      return;
    }
    onChange(draftValue);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const clearDate = () => {
    setDraftValue("");
    onChange("");
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const changeMonth = (offset) => {
    const nextMonth = monthStart(viewDate, offset);
    if (isMonthSelectable(nextMonth, minDate, maxDate)) {
      setViewDate(nextMonth);
    }
  };

  return (
    <div
      ref={containerRef}
      className="absolute right-1 top-1/2 z-50 -translate-y-1/2"
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={toggleCalendar}
        className="inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
      >
        <CalendarDays aria-hidden="true" size={18} />
      </button>
      {isOpen && (
        <div
          ref={popoverRef}
          id={id}
          role="dialog"
          aria-label={label}
          className={`absolute right-0 z-50 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2.5 text-slate-800 shadow-xl ${
            placement === "top"
              ? "bottom-full mb-2 max-h-[calc(100dvh-1rem)]"
              : "top-full mt-2 max-h-[calc(100dvh-4rem)]"
          }`}
        >
          <div className="mb-2 flex items-center gap-1">
            <button
              type="button"
              aria-label={previousMonthLabel}
              disabled={
                !isMonthSelectable(monthStart(viewDate, -1), minDate, maxDate)
              }
              onClick={() => changeMonth(-1)}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft size={17} aria-hidden="true" />
            </button>
            <label className="sr-only" htmlFor={`${id}-month`}>
              {monthLabel}
            </label>
            <select
              id={`${id}-month`}
              aria-label={monthLabel}
              value={displayedMonth}
              onChange={(event) =>
                setViewDate(
                  new Date(displayedYear, Number(event.target.value), 1),
                )
              }
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-semibold focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-100"
            >
              {months.map(({ month, name }) => (
                <option
                  key={month}
                  value={month}
                  disabled={
                    !isMonthSelectable(
                      new Date(displayedYear, month, 1),
                      minDate,
                      maxDate,
                    )
                  }
                >
                  {name}
                </option>
              ))}
            </select>
            <label className="sr-only" htmlFor={`${id}-year`}>
              {yearLabel}
            </label>
            <select
              id={`${id}-year`}
              aria-label={yearLabel}
              value={displayedYear}
              onChange={(event) =>
                setViewDate(
                  new Date(Number(event.target.value), displayedMonth, 1),
                )
              }
              className="w-20 shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-semibold focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-100"
            >
              {years.map((year) => (
                <option
                  key={year}
                  value={year}
                  disabled={
                    !isMonthSelectable(
                      new Date(year, displayedMonth, 1),
                      minDate,
                      maxDate,
                    )
                  }
                >
                  {yearFormat.format(year)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={nextMonthLabel}
              disabled={
                !isMonthSelectable(monthStart(viewDate, 1), minDate, maxDate)
              }
              onClick={() => changeMonth(1)}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </div>
          <div className="mb-1 grid grid-cols-7 text-center text-xs font-semibold text-slate-600">
            {weekdays.map((weekday, index) => (
              <span key={`${weekday}-${index}`} className="py-1.5">
                {weekday}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {days.map((date, index) => {
              if (!date) {
                return <span key={`empty-${index}`} aria-hidden="true" />;
              }
              const dateValue = calendarDateToISO(date);
              const isSelected =
                dateValue === (confirmSelection ? draftValue : value);
              const isToday = dateValue === todayISO;
              const isSelectable = isCalendarDateSelectable(
                dateValue,
                minDate,
                maxDate,
              );

              return (
                <button
                  key={dateValue}
                  type="button"
                  aria-label={fullDateFormat.format(date)}
                  aria-pressed={isSelected}
                  aria-current={isToday ? "date" : undefined}
                  disabled={!isSelectable}
                  onClick={() => chooseDate(date)}
                  className={`grid h-9 w-full place-items-center rounded-lg text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:text-slate-400 ${
                    isSelected
                      ? "bg-teal-700 font-semibold text-white hover:bg-teal-800"
                      : isToday
                        ? "font-semibold text-teal-800 ring-1 ring-teal-300 hover:bg-teal-50"
                        : "text-slate-700 hover:bg-teal-50"
                  }`}
                >
                  {numberFormat.format(date.getDate())}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between border-t border-slate-100 pt-2">
            <button
              type="button"
              disabled={!(confirmSelection ? draftValue : value)}
              onClick={clearDate}
              className="rounded-lg px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {clearLabel}
            </button>
            {confirmSelection ? (
              <button
                type="button"
                disabled={
                  !draftValue ||
                  !isCalendarDateSelectable(draftValue, minDate, maxDate)
                }
                onClick={confirmDate}
                className="rounded-lg px-2 py-1.5 text-sm font-semibold text-teal-700 hover:bg-teal-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {confirmLabel}
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  !isCalendarDateSelectable(
                    calendarDateToISO(today),
                    minDate,
                    maxDate,
                  )
                }
                onClick={() => chooseDate(today)}
                className="rounded-lg px-2 py-1.5 text-sm font-semibold text-teal-700 hover:bg-teal-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {todayLabel}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
