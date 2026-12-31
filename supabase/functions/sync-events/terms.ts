type Ticket = {
  name?: string;
  free?: boolean;
  donation?: boolean;
  cost?: { value?: number } | null;
};
export type Terms = {
  ticket_classes?: Ticket[];
  is_free?: boolean;
  description?: { text?: string };
};

// Only explicit admission statements count. Do not price a listing from incidental
// references to food, parking, sponsors or inventory.
export function admission(event: Terms, detail: string | null) {
  const uncertain = "Check tickets";
  const classes = event.ticket_classes ?? [];
  if (!Array.isArray(classes)) return uncertain;
  let free = false, paid = false;
  for (const ticket of classes) {
    if (!ticket || typeof ticket !== "object") return uncertain;
    if (
      ticket.donation ||
      /\b(donations?|optional|add[- ]?ons?|refreshments?|parking|lunch|merchandise)\b/i.test(
        ticket.name ?? "",
      )
    ) continue;
    const amount = ticket.cost?.value;
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) return uncertain;
    if (ticket.free === true && !amount) free = true;
    else if (ticket.free !== true && (amount ? amount > 0 : amount == null && ticket.free === false)) {
      paid = true;
    } else return uncertain;
  }
  const text = [event.description?.text, detail].join("\n");
  if (
    /\b(?:no|not|without|isn't|aren't)\s+(?:any\s+)?free\b|\bfree (?:tickets?|entry|admission)\s+(?:is|are)?\s*not\b/i
      .test(text)
  ) return uncertain;
  const noCharge =
    /\b(?:free (?:admission|entry|tickets?)|(?:admission|entry|tickets?)\s*(?:is|are|:|-)?\s*free)\b/i.test(
      text,
    );
  const admissionCharge =
    /\b(?:paid (?:admission|entry|tickets?)|(?:admission|entry|tickets?)\s*(?:is|are|:|-|costs?)?\s*(?:paid\b|\$[1-9]\d*))/i;
  // Identify the purchase itself before treating a dollar amount as a guest fee.
  const guestPurchase =
    /\b(?:guests?|non[- ]?members?)\s+(?:(?:must|may|can)\s+)?(?:(?:buy|purchase|pay)\s+(?:a\s+)?)?\$[1-9]\d*(?:\.\d+)?([^.!?;\n]*)/gi;
  let charge = admissionCharge.test(text);
  for (const [, purchase] of text.matchAll(guestPurchase)) {
    if (/\b(?:optional|donation|lunch|refreshments?|parking|merchandise|add[- ]?on)\b/i.test(purchase)) {
      continue;
    }
    if (purchase.trim() && !/\b(?:tickets?|entry|admission|registration|attend)\b/i.test(purchase)) {
      return uncertain;
    }
    charge = true;
  }
  const distinct = /\b(?:guests?|non[- ]?members?|members? only|members? and)\b/i.test(text);
  if (free && paid) return "Free and paid options";
  if ((free || noCharge) && (paid || charge)) return distinct ? "Free and paid options" : uncertain;
  if (paid) return "Paid";
  if (free) return "Free";
  if (charge) return event.is_free === true ? uncertain : "Paid";
  if (noCharge || event.is_free === true) return "Free";
  return uncertain;
}

// Eventbrite does not currently supply a verified structured-content fingerprint.
// Only a source able to independently certify the exact text could enable reuse.
export async function description<T>(
  previous: string | null,
  read: () => Promise<T>,
  proof?: { verifiedContent: string | null },
) {
  return proof && proof.verifiedContent === previous ? previous : await read();
}
