const rules = [
    ['Spreadsheets', /spreadsheet|\bcharts?\b|\bformulas?\b|\bcells?\b|\brows?\b|\bcolumns?\b|read the bars|table or chart|tables can become pictures|turn .* into a table|data analysis|budget planning/i,
        /^(spreadsheet|cell|row|column|chart|formula|cell reference|countif|axis|table|clean data|visualization|calculation)$/i],
    ['3D design', /\b3d\b|tinkercad|eraser|measured model|model has three dimensions|simple shapes|model; build/i,
        /^(3d|tinkercad|dimension|dimensions|length|width|depth|resize|rotate)$/i],
    ['Physical computing', /micro.?bit|arduino|\bsensors?\b|\bled\b|\brgb\b|\bserial\b|\banalog\b|physical computing|button|counter|night.light|distance|warning|mandrake|radio|threshold|a press changes|reading triggers|inputs? .*outputs?|inputs? change|outputs communicate|parts have jobs|signals need|devices (?:decide|react)|simulator or real device/i,
        /^(micro:bit|microbit|arduino|sensor|ultrasonic|threshold|led|rgb|analog|servo|breadboard|accelerometer|wiring)$/i],
    ['Scratch and games', /scratch|game|catch the star|repeat a .*task|deliver with a .*loop/i,
        /^(scratch|sprite|costume|backdrop|game loop|game shell|obstacle|game logic)$/i],
    ['Python', /python|list methods|loops and strings|numbers and selection|loops and branches|first python/i,
        /^(python|print|elif|indentation|integer|float|list method|append|len|range)$/i],
    ['App design', /lunch.?app|lunch (?:map|app)|signup app|app design|user needs|events and flow|what starts the action|flowcharts/i,
        /^(app|wireframe|screen change|event map|user needs|screen)$/i],
    ['Online safety', /online (?:safety|dangers|risk|privacy)|safety (?:check|decisions)|safe (?:response|search)|message risk|digital footprint|apps and attention|hoax|fakes|personal data|social engineering|malware|security risk|risk map|project.copy risk|public can travel|pause before you send|fast search/i,
        /^(phishing|malware|ransomware|password|privacy|protection|probability|misinformation|disinformation|hoax|firewall|sensitive data)$/i],
    ['Digital media', /digital media|picture|sound|audio|pixel|binary|two symbols|representation|layout|campaign|clear message|message clear|blog|publish|one fact, one action/i,
        /^(pixel|bit|binary|byte|sample|sample rate|resolution|compression|color depth|caption|layout|blog|vector graphic|svg|markup|audience)$/i],
    ['Web and networks', /\bdns\b|\bweb\b|website|packets|invisible systems|networks?|internet/i,
        /^(dns|url|html|http|packet|network|internet|router|browser)$/i],
    ['Files and backups', /backup|one copy|saved files|three files|file management|organis[ez].*files|archive/i,
        /^(backup|folder|file name|filename|file extension|archive)$/i],
    ['Research and sources', /credit shows respect|sources and lists|research|citation|copyright|plagiarism|search and portfolio/i,
        /^(citation|plagiarism|credible|lateral reading|corroboration)$/i],
    ['Sustainability and robotics', /recycl|e.waste|robots?|old devices|repair or replace|22 percent/i,
        /^(recycling|e-waste|robot|robotics|sustainability|calibration|forward|movement)$/i],
    ['Artificial intelligence', /\bai\b|artificial intelligence/i, /^(artificial intelligence|machine learning)$/i],
    ['Project design and testing', /steam|project|prototype|plan before|plan needs|a goal|test area|tests become|test one piece|best evidence|evidence of|evidence$|small projects|station|debug|wrong result|explain what changed|user testing|design tools|safety can be designed|data helps teams/i,
        /^(prototype|test|feedback|test case|test criteria|success criteria|problem statement|proposal|logbook|success rule|portfolio|reliability)$/i],
    ['Presenting and teamwork', /present|demonstrat|demo means|explain|teamwork|partners|shared work|guide first|best attempt|perfect run|useful or creative|reading is not responding|readiness/i,
        /^(presentation|demonstrate|reflection|speaking notes|team role|collaborate|communicate)$/i],
    ['Programming fundamentals', /coding|if then|input, process|loops save|variables|sequence|shorter code|conditions|reset|speed and time|challenges can be small/i,
        /^(algorithm|sequence|loop|variable|condition|if\/then|if\/else|subroutine|decomposition|operator|hardware|software)$/i]
];

const reviewedTitles = new Map([
    ['G6 T3 W09 Part 2 - Build and check your model', ['3D design']],
    ['Microcontrollers Are Tiny Computers', ['Physical computing']],
    ['Grade 6 T1 Practice: March Week 2 - Sending Messages', ['Web and networks']],
    ['Grade 6 T2 Practice: July Week 9 - Mini-Challenge Plan', ['Sustainability and robotics', 'Project design and testing']],
    ['Grade 9 IT Practice: March Week 3 - Lab Routine', ['Physical computing']]
]);

export function classifyLibraryMaterial(material) {
    const words = Array.isArray(material.content) ? material.content.map(item => String(item.word || '')) : [];
    const title = String(material.title || '');
    if (/^(new|test) vocabulary$/i.test(title) && !words.length) return [];
    if (reviewedTitles.has(title)) return [...reviewedTitles.get(title)].sort();
    const matches = rules.filter(([, titlePattern, wordPattern]) => titlePattern.test(title) || words.some(word => wordPattern.test(word)));
    return matches.map(([topic]) => topic).sort((first, second) => first.localeCompare(second));
}
