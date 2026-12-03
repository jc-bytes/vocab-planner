# Game checkpoint storage

Students, teachers and normal application reads receive the original game document from `public.student_activity_state`. The physical table in the private schema retains the original compound key and row-level security policy. The two database writers that save unit work upsert the physical row and compare both its fallback JSON and its typed fields. The public view also supports administrator INSERT, UPDATE and DELETE. Any new operator using PostgreSQL ON CONFLICT directly must use the physical table or the existing unit-work routine. PostgreSQL cannot target this view with a conflict constraint. No existing client or Edge Function uses that interface.

A Matching checkpoint points to the immutable edition of the lesson the student saw. Ordered word indices, current board order, counters and the five values for each finished round use native integer fields and arrays in the checkpoint. The codec only accepts a representation whose expanded JSON text exactly equals the input. Ambiguous word matches, out-of-range values and unknown formats retain the complete original. Editing the source under an operator account first restores the original wording to dependent checkpoints. Editing or removing a student's checkpoint still preserves any finished attempt that used it.

Fill-in-the-blank stores the order of the shuffled words as positions in the same frozen edition. A word with different old wording stays in a small list of literal exceptions. If none of the words matches, the whole board remains in its old form. An unknown field also keeps the original board.

Flashcards keeps the original device timestamp, selected card, answered and viewed card order, hint state and per-card counts. These fields need no published-edition reference. Unexpected keys or new card identifiers keep the complete original.

The database rewrites one changed game checkpoint at a time. A changed counter still creates a PostgreSQL row version on this design. Separate entries for every card or click would add keys and indexes. The grade book, coins, written drafts and saved alternative unit versions keep their own existing storage.

Use `supabase/snippets/db_space_audit.sql` for physical sizes. Backup and retirement tools that enumerate only public physical tables must also cover `private.student_activity_state`. Verification of student-visible content can continue to read the public view. A bulk truncate of the physical table remains blocked while grading history exists.
