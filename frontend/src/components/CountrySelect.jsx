import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Globe2 } from "lucide-react";
import { countryFlagAsset } from "../utils/countryFlags.js";
import { filterCountryOptions } from "../pages/countryDropdownUtils.js";

export default function CountrySelect({
  countries,
  language,
  value,
  onChange,
  label,
  placeholder,
  searchLabel,
  noResultsLabel,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuPosition, setMenuPosition] = useState(null);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const searchInputRef = useRef(null);
  const optionRefs = useRef([]);
  const listboxId = useId();
  const options = useMemo(
    () =>
      countries.map((country) => ({
        ...country,
        flagSrc: countryFlagAsset(country),
      })),
    [countries],
  );
  const filteredOptions = useMemo(
    () => filterCountryOptions(options, searchQuery, language),
    [language, options, searchQuery],
  );
  const activeOptionIndex = Math.min(
    activeIndex,
    Math.max(0, filteredOptions.length - 1),
  );
  const selectedCountry = options.find((country) => country.isoCode === value);

  useEffect(() => {
    if (!isOpen) return undefined;

    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;

      const viewportPadding = 8;
      const width = Math.min(
        rect.width,
        Math.max(0, window.innerWidth - viewportPadding * 2),
      );
      const left = Math.max(
        viewportPadding,
        Math.min(rect.left, window.innerWidth - width - viewportPadding),
      );
      const spaceBelow = window.innerHeight - rect.bottom - viewportPadding;
      const spaceAbove = rect.top - viewportPadding;
      const openAbove = spaceBelow < 260 && spaceAbove > spaceBelow;
      const availableHeight = openAbove ? spaceAbove : spaceBelow;
      const maxHeight = Math.max(80, Math.min(360, availableHeight));
      const top = openAbove
        ? Math.max(viewportPadding, rect.top - maxHeight - 4)
        : Math.min(
            rect.bottom + 4,
            window.innerHeight - maxHeight - viewportPadding,
          );

      setMenuPosition({ left, top, width, maxHeight });
    };
    const closeOnOutsideInteraction = (event) => {
      if (
        !rootRef.current?.contains(event.target) &&
        !menuRef.current?.contains(event.target)
      ) {
        setIsOpen(false);
        setSearchQuery("");
      }
    };

    updatePosition();
    document.addEventListener("pointerdown", closeOnOutsideInteraction);
    document.addEventListener("focusin", closeOnOutsideInteraction);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    const focusFrame = window.requestAnimationFrame(() =>
      searchInputRef.current?.focus(),
    );
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("pointerdown", closeOnOutsideInteraction);
      document.removeEventListener("focusin", closeOnOutsideInteraction);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [isOpen]);

  useEffect(() => {
    optionRefs.current[activeOptionIndex]?.scrollIntoView?.({
      block: "nearest",
    });
  }, [activeOptionIndex, filteredOptions.length]);

  const closeDropdown = (restoreFocus = false) => {
    setIsOpen(false);
    setSearchQuery("");
    if (restoreFocus) triggerRef.current?.focus();
  };

  const openDropdown = (index = 0) => {
    const optionIndex = options.length
      ? ((index % options.length) + options.length) % options.length
      : 0;
    setSearchQuery("");
    setActiveIndex(optionIndex);
    setIsOpen(true);
  };

  const selectCountry = (country) => {
    onChange(country.isoCode);
    closeDropdown(true);
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      closeDropdown(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const selectedIndex = options.findIndex(
      (country) => country.isoCode === value,
    );
    openDropdown(
      selectedIndex >= 0
        ? selectedIndex + (event.key === "ArrowDown" ? 1 : -1)
        : event.key === "ArrowDown"
          ? 0
          : options.length - 1,
    );
  };

  const handleSearchKeyDown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!filteredOptions.length) return;
      event.preventDefault();
      setActiveIndex(
        (activeIndex +
          (event.key === "ArrowDown" ? 1 : -1) +
          filteredOptions.length) %
          filteredOptions.length,
      );
    } else if (event.key === "Enter" && filteredOptions[activeOptionIndex]) {
      event.preventDefault();
      selectCountry(filteredOptions[activeOptionIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeDropdown(true);
    } else if (event.key === "Tab") {
      closeDropdown();
    }
  };

  const renderCountry = (country, compact = false) => (
    <>
      {country.flagSrc ? (
        <img
          src={country.flagSrc}
          alt=""
          aria-hidden="true"
          draggable="false"
          className="h-[18px] w-6 shrink-0 rounded-[2px] border border-slate-200 object-contain"
        />
      ) : (
        <Globe2
          className="h-[18px] w-6 shrink-0 text-slate-400"
          aria-hidden="true"
        />
      )}
      <span className="min-w-0 flex-1 truncate">{country.displayName}</span>
      {!compact && (
        <span className="shrink-0 text-xs font-normal text-slate-500">
          ({country.isoCode})
        </span>
      )}
    </>
  );

  return (
    <div className="relative mt-1.5" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="flex w-full items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-left text-slate-900 outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100"
        aria-label={`${label}: ${
          selectedCountry?.displayName || value || placeholder
        }`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        onClick={() => {
          if (isOpen) closeDropdown();
          else openDropdown();
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {selectedCountry ? (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {renderCountry(selectedCountry, true)}
          </span>
        ) : value ? (
          <span className="min-w-0 flex-1 truncate text-slate-900">
            {value}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-slate-400">
            {placeholder}
          </span>
        )}
        <ChevronDown
          size={16}
          className="shrink-0 text-slate-500"
          aria-hidden="true"
        />
      </button>
      {isOpen &&
        menuPosition &&
        createPortal(
          <div
            ref={menuRef}
            className="z-[1000] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
            style={{
              position: "fixed",
              left: menuPosition.left,
              top: menuPosition.top,
              width: menuPosition.width,
              maxHeight: menuPosition.maxHeight,
            }}
          >
            <input
              ref={searchInputRef}
              type="search"
              role="combobox"
              aria-label={searchLabel}
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listboxId}
              aria-activedescendant={
                filteredOptions[activeOptionIndex]
                  ? `${listboxId}-option-${activeOptionIndex}`
                  : undefined
              }
              placeholder={searchLabel}
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleSearchKeyDown}
              className="w-full border-0 border-b border-slate-200 px-3 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:ring-0"
            />
            <div
              id={listboxId}
              role="listbox"
              aria-label={label}
              className="overflow-y-auto p-1"
              style={{ maxHeight: Math.max(48, menuPosition.maxHeight - 48) }}
            >
              {filteredOptions.map((country, index) => (
                <div
                  key={country.isoCode}
                  id={`${listboxId}-option-${index}`}
                  ref={(element) => {
                    optionRefs.current[index] = element;
                  }}
                  role="option"
                  aria-selected={country.isoCode === value}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm ${
                    country.isoCode === value
                      ? "bg-blue-50 font-semibold text-blue-800"
                      : index === activeOptionIndex
                        ? "bg-slate-100 text-slate-900"
                        : "text-slate-700 hover:bg-slate-50"
                  }`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActiveIndex(index)}
                  onClick={() => selectCountry(country)}
                >
                  {renderCountry(country)}
                  {country.isoCode === value && (
                    <Check
                      size={16}
                      className="shrink-0 text-blue-700"
                      aria-hidden="true"
                    />
                  )}
                </div>
              ))}
              {filteredOptions.length === 0 && (
                <div
                  role="status"
                  className="px-3 py-4 text-center text-sm text-slate-500"
                >
                  {noResultsLabel}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
