# CSC336 Final Task 3 P06 Checklist (from PDF, 2026-12-19)

Source: ~/workspace/user/files/CSC336_Task_3_P06.pdf
Rule: exactly as PDF, 100% same, nothing more, nothing less. Task 1+2 preserved.
Exception: sir instructed README test passwords; new judge credentials only in
private submission message, not repo.

- [x] Public program browse by day and venue; event remaining places;
      published awaiting allocation = unscheduled, still registrable
- [x] Participant confirmed sessions time order; waiting + unscheduled separate
- [x] One invoice per confirmed entry incl. pre-program confirmations
- [x] 15% discount if confirmation strictly before registration midpoint;
      original confirmation time decides; round nearest rupee halves up
- [x] Admin venues: unique code, name, positive seats
- [x] Workshop seats = advertised places; Competition seats = 5 x team capacity
      regardless of enrollment; capacity reduction preserves allocations
- [x] Organizer assigns owned event to one venue + one festival day;
      09:00-18:00 PKT, on hour/half hour, positive duration
- [x] Move allowed, never revert to unscheduled; back-to-back allowed
- [x] No overlapping booking for venue, confirmed participant, assigned judge
- [x] Simulated payment of full outstanding by workshop entrant / captain at
      confirmation; zero charge settled immediately; roster statement access
      retained incl. after withdrawal; no real payment
- [x] Conflicting move identifies affected records without exposing other
      event's private roster; rejected move leaves program intact
- [x] First allocation + each successful move notify confirmed participants
- [x] Simultaneous incompatible venue reservations: only one succeeds;
      obsolete-version change rejected; organizer can retrieve current allocation
- [x] Member schedule conflict prevents confirmation, not joining full queue;
      after schedule change/withdrawal settlement code-ascending, division
      C>B>A then queue order, award counts allowance, skipped retain places
- [x] Admin verify/reject pending payment, rejection reason; one pending per
      entry; references unique trimmed case-insensitive even after rejection;
      replacement fresh reference; settled invoice no further payments
- [x] Attendance after registration closes, scheduled event, festival clock;
      fixes venue/session/roster; every confirmed member present/absent before
      final; only fully settled entries present; final cannot be revised
- [x] Voluntary withdrawal refund 80% verified, organizer withdrawal 100%,
      halves up; void balance + pending; later registration own statement
- [x] Scheduled competition 3 distinct judges by organizer; judge sees only
      assigned, session, eligible teams, own progress; assignments fixed at
      first evaluation; workshop attendance without scores
- [x] Admin cancel published event until attendance opens; releases venue,
      judges, active entries recorded withdrawn, invitations ended, session
      removed, public cancellation record preserved; settle elsewhere,
      nobody admitted to canceled event; cannot reopen
- [x] Canceled: every verified payment fully refundable incl. previously
      withdrawn, replaces earlier entitlement, deduct refunded; installments
      distinct transaction IDs, none exceeds unpaid entitlement
- [x] Qualification: captain + >=75% roster present, captain once, headcount
      rounded up; excluded see reason, no rank; judge private drafts, scores
      only eligible after attendance final
- [x] Cancellation voids unpaid balances + pending, notifies every affected
      entrant incl. refund-changed; distinguish verified-before vs pending-at
      cancellation
- [x] Simultaneous decisions respect balances/capacities; repeats do not repeat
      financial/allocation/notification effects; transaction ID reuse for
      different operation rejected; identical retry after lost response = one outcome
- [x] Judge scores whole 0-100 Design/Execution/Impact, all three required;
      revise own before publication; every submitted version author + festival
      time preserved; unfinished revision never replaces submitted
- [x] Participant statement: original fee, discount, charge, verified, balance,
      refund entitlement, installments, refund due; admin by entry ID or
      payment reference; reports filtered jointly organizer+event; counts by
      status, verified receipts, refunds paid/outstanding, net cash retained
- [x] Criterion average of 3 judges; Design 20% Execution 35% Impact 45%;
      rank descending unrounded total, then Impact average, then entry order;
      consecutive ranks from 1; display 2 decimals halves up
- [x] Owner publishes once every eligible team has 3 evaluations and >=1
      qualifies; unpublished private to authors; publication locks ordinary
      edits, first immutable ranking, notify eligible members; visitors select
      competition + publication version; members see averages/rank/score
- [x] Recorded captain challenges one criterion once per competition, written
      grounds; window first publication to exactly 24 festival hours later
      excluding closing instant; new publication never restarts; timely
      appeals actionable after closing
- [x] Admin rules once per appeal with reasons; superseded-ranking decision
      needs fresh review of current version; acceptance replaces disputed
      average with different certified whole score 0-100; preserve judge
      records + earlier rulings; one new ranking per acceptance; rejection
      leaves ranking; notify appellant + rank/score-changed members
- [x] Admin audit trace allocations/payments/cancellations/rulings by event +
      action, actor, festival time, before/after; automated = System
- [x] React + deployed Node/Express API + MongoDB; server enforces permissions
      and computes outcomes; independent sessions agree after refresh
- [x] Deploy final commit existing HTTPS site; submit site + API base URLs,
      repo, commit ID, dedicated access each role incl. three judges;
      API operations documented in repository; credentials out of GitHub
