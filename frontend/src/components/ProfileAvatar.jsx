export default function ProfileAvatar({
  src,
  name,
  frameClassName = "",
  imageClassName = "",
  fallbackClassName = "",
}) {
  const initials =
    String(name || "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0] || "")
      .join("")
      .toUpperCase() || "?";

  return (
    <span className={frameClassName}>
      {src ? (
        <img className={imageClassName} src={src} alt="" />
      ) : (
        <span className={fallbackClassName} aria-hidden="true">
          {initials}
        </span>
      )}
    </span>
  );
}
