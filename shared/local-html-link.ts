// Split before decoding so %23 in a filename stays separate from a page anchor.
export const splitLocalHtmlLink = (href: string) => {
  const suffixStart = href.search(/[?#]/)
  const fileHref = suffixStart === -1 ? href : href.slice(0, suffixStart)
  if (!/\.html?$/i.test(fileHref)) {
    return null
  }
  return { fileHref, suffix: suffixStart === -1 ? '' : href.slice(suffixStart) }
}
