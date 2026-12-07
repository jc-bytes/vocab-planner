export async function classCompletionBoard(rpc, getSchoolId, schoolId, filters, options = {}) {
    const current = () => {
        options.signal?.throwIfAborted();
        if (!schoolId || getSchoolId() !== schoolId) throw new Error('The selected school changed. Open the board again.');
    };
    current();
    const report = await rpc('teacher_class_completion_board_v1', {
        p_school_id: schoolId, p_class_id: filters.classId, p_school_year: Number(filters.schoolYear),
        p_kind: filters.kind || 'all', p_search: filters.search || '',
        p_release_from: filters.releaseFrom || null, p_release_to: filters.releaseTo || null,
        p_student_offset: filters.studentOffset || 0, p_student_limit: 25,
        p_assignment_offset: filters.assignmentOffset || 0, p_assignment_limit: 5
    }, options);
    current();
    const fail = () => { throw new Error('The completion board is incomplete. Refresh the board.'); };
    if (!report || !Array.isArray(report.students) || !Array.isArray(report.columns) || !Array.isArray(report.cells)
        || !Number.isInteger(report.totalStudents) || !Number.isInteger(report.totalAssignments)
        || report.totalStudents < 0 || report.totalAssignments < 0 || report.class?.id !== filters.classId
        || Number(report.class?.schoolYear) !== Number(filters.schoolYear) || !Number.isFinite(Date.parse(report.asOf))
        || report.studentOffset !== (filters.studentOffset || 0) || report.assignmentOffset !== (filters.assignmentOffset || 0)) fail();
    const students = new Set(report.students.map(student => student.studentId));
    const columns = new Set(report.columns.map(column => column.id));
    if (students.size !== report.students.length || columns.size !== report.columns.length
        || [...students, ...columns].some(id => typeof id !== 'string' || !id)) fail();
    const expectedStudents = Math.min(25, Math.max(0, report.totalStudents - (filters.studentOffset || 0)));
    const expectedColumns = Math.min(5, Math.max(0, report.totalAssignments - (filters.assignmentOffset || 0)));
    if (students.size !== expectedStudents || columns.size !== expectedColumns) fail();
    const cells = new Set();
    for (const cell of report.cells) {
        const key = JSON.stringify([cell.studentId, cell.assignmentId]);
        if (!students.has(cell.studentId) || !columns.has(cell.assignmentId) || cells.has(key)) fail();
        cells.add(key);
    }
    if (cells.size !== students.size * columns.size) fail();
    return report;
}
