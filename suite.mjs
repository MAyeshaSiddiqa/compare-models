const contract='Return only JSON with keys op ("all" or "any"), fields (the two input names), and action.';
export const cases=[
 {id:'release',fields:['reviewed','tested'],op:'all',action:'release'},
 {id:'reminder',fields:['overdue','flagged'],op:'any',action:'notify'},
 {id:'archive',fields:['closed','exported'],op:'all',action:'archive'}
];
export function casePrompt(c){return 'Create a workflow. Use '+c.op+' of '+c.fields.join(', ')+' to trigger action '+c.action+'. '+contract;}