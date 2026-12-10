/**
 * Chamfered button for React. Same markup and classes as ChamferButton.astro; import
 * src/styles/chamfer-button.css once in the app.
 *
 *   <ChamferButton href="/near/">See birds near me</ChamferButton>
 *   <ChamferButton variant="outline" href="/species/">Browse species</ChamferButton>
 *   <ChamferButton variant="dark" disabled onClick={save}>Save</ChamferButton>
 *
 * The site has no React yet, so this folder is left out of tsconfig.json; take it out of
 * "exclude" once react and @types/react are installed.
 */
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "outline" | "dark";

type Common = {
  variant?: Variant;
  /** Show the → at the end. Defaults to on for primary buttons. */
  arrow?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
};

type AsLink = Common & { href: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof Common | "href">;
type AsButton = Common & { href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof Common>;

export type ChamferButtonProps = AsLink | AsButton;

export function ChamferButton(props: ChamferButtonProps) {
  const { variant = "primary", arrow, disabled, className, children } = props;
  const cls = ["cbtn", `cbtn--${variant}`, className].filter(Boolean).join(" ");
  const content = (
    <>
      {children}
      {(arrow ?? variant === "primary") && (
        <span className="cbtn__arrow" aria-hidden="true">
          →
        </span>
      )}
    </>
  );

  if (props.href !== undefined) {
    const { variant: _v, arrow: _a, disabled: _d, className: _c, children: _ch, href, ...rest } = props;
    return (
      <a className={cls} href={disabled ? undefined : href} aria-disabled={disabled || undefined} {...rest}>
        {content}
      </a>
    );
  }

  const { variant: _v, arrow: _a, disabled: _d, className: _c, children: _ch, type = "button", ...rest } = props;
  return (
    <button className={cls} type={type} disabled={disabled} {...rest}>
      {content}
    </button>
  );
}

export default ChamferButton;
