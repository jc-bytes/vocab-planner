# Sparks progress reports for Google Classroom

**Status** Steps 1 through 4 are implemented and verified locally. The remaining step is the Classroom pilot.

## Classroom workflow

Teachers can request evidence of progress whenever they need it during the school year. In Sparks, the teacher selects a class and report filters, copies one link, and posts it in Google Classroom. Each student opens that link, signs in if needed, and sees their own matching work. They click **Download PDF** and attach the file to the Classroom assignment.

For example, a teacher can request October's Word Hunt work for the Internet Safety unit. Every student in the section gets the same link. The report page shows the class and filters above **Download PDF**, and the file is named automatically.

## Build order

1. **Use the same results for students and teachers.** Class Progress and the student report share the rule for counting required vocabulary activities. New work needs verified completion. Older work that Sparks already treated as complete keeps that status. Approved replacement work counts and appears as **Replacement credit**. It covers one student at a time. Students can read their own report while enrolled. Teachers can read reports for active students in the classes they actively teach. A month is a date range, so the same report also supports custom dates, activity, and vocabulary unit.

   The dates include both ends of the range in the school’s time zone and select when work became available. Late work stays in its original period. Closed assignments still count. Scheduled, withdrawn, and retired work stays out. If Sparks can’t tell what an older assignment required, it shows that separately and keeps it out of the totals.

   The report shows the first recorded vocabulary completion from a fully captured attempt. When the original work earned replacement credit, the report labels the original completion date. Running accuracy starts with the first fully captured result. Each following result for the same assignment, activity, and measurement type updates it to (current accuracy + new accuracy) / 2 without rounding. For example, 50%, 100%, and 100% give 50%, 75%, and 87.5%. The latest measurement type determines which results to use, so a solve rate and an answer accuracy are never combined. Generic progress scores and partial records are skipped. Reading checks show the submission date when available. A reading check completed automatically uses that date for completion too. Checks completed by teacher review can show **Completed** with no completion date.

   **Local check.** Compare Class Progress with the student report. Cover explicit and older completion rules, approved replacement credit, both date boundaries, late work, missing measurements, a perfect retry, and access after removal. [Completion board model](../js/teacherStudentInsightModel.js)

2. **Copy a report link from Class Progress.** Apply a month or custom range and choose an activity. Open **Share a progress report** to choose a vocabulary unit, see the exact scope, and copy the link. The class table in that panel shows completion for the chosen scope. Select a student there to preview their report. Share the same link with the whole section.

   **Local check.** A copied link kept the filters through sign-in and showed two students their own results. A student outside the class saw an access message. The browser check uses test accounts and simulated network responses. The database check separately verifies real access rules and matching report data.

3. **Download the linked student report.** Select **Download PDF** below the fixed filters. The PDF shows the student, section when available, report filters, and the same completion and results as the page. The filename includes the student, date range, and any selected activity or vocabulary unit. Empty and unavailable reports explain the problem and hide the download.

   **Local check.** Two test accounts downloaded their own reports. The files matched the displayed work and used the expected filenames. A longer sample printed across several pages with repeated table headings.

4. **Review work in My Progress.** Open the **My Progress** tab and select an enrolled class, this month, last month, or custom dates. Add an activity or vocabulary unit and select **Show progress**. Download a PDF when work matches.

   **Local check.** A student changed all four filters, downloaded a PDF, and reopened the teacher's link. Matching filters produced the same report and filename. The teacher's link kept its original scope.

5. **Pilot with one Classroom assignment.** After the local checks pass and the feature is available to the class, the teacher posts one Sparks report link. Check whether students submit the intended PDF without asking which dates to pick or which file to upload. Use any mistakes in that pilot to decide what to improve next.

## End of year

Reports are available throughout the year. Exporting a report, archiving a section, and permanently deleting records are separate actions. Year-end retention decisions belong outside this build plan.
