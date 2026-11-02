# Review checklist

Things reviewers of n8n-io/n8n keep raising, most frequent first. Each line shows how often it was flagged in the review history.

1. [ ] **Do mocks accurately simulate conditions and assert all relevant interactions?**  
   _Flawed Test Logic_ · flagged 19 times across 15 PRs
2. [ ] **Do tests use appropriate inputs and assertions to cover all relevant scenarios?**  
   _Flawed Test Logic_ · flagged 16 times across 15 PRs
3. [ ] **Are operations idempotent and state transitions handled atomically?**  
   _Correctness and Logic Bugs_ · flagged 15 times across 5 PRs
4. [ ] **Is `persist-credentials: false` set in the checkout action?**  
   _Security_ · flagged 12 times across 4 PRs
5. [ ] **Do CSS rules render components correctly across all scenarios?**  
   _UI and UX_ · flagged 11 times across 6 PRs
6. [ ] **Is the Oxlint configuration precise, complete, and up-to-date?**  
   _Build, Config, and Dependencies_ · flagged 10 times across 8 PRs
7. [ ] **Is the lease status checked before critical operations?**  
   _Correctness and Logic Bugs_ · flagged 10 times across 5 PRs
8. [ ] **Is the code easy for others to understand and maintain?**  
   _Code Quality and Style_ · flagged 10 times across 5 PRs
9. [ ] **Is all relevant documentation updated with the changes?**  
   _Docs and Comments_ · flagged 7 times across 5 PRs
10. [ ] **Are new code paths and edge cases covered by comprehensive tests?**  
   _Missing Test Coverage_ · flagged 7 times across 3 PRs
11. [ ] **Is all new or modified logic verified by a corresponding test case?**  
   _Missing Test Coverage_ · flagged 6 times across 6 PRs
12. [ ] **Do all token operations adhere to security best practices?**  
   _Security_ · flagged 6 times across 3 PRs
13. [ ] **Do tests correctly simulate scenarios and include specific assertions?**  
   _Flawed Test Logic_ · flagged 5 times across 4 PRs
14. [ ] **Does the API contract include all possible responses and metadata?**  
   _API Design and Contracts_ · flagged 5 times across 4 PRs
15. [ ] **Is duplicated test logic extracted into helper functions?**  
   _Test Design and Maintainability_ · flagged 5 times across 4 PRs
16. [ ] **Are changes to data access or business logic accompanied by tests?**  
   _Missing Test Coverage_ · flagged 5 times across 4 PRs
17. [ ] **Are new credential management features covered by component and integration tests?**  
   _Missing Test Coverage_ · flagged 5 times across 4 PRs
18. [ ] **Are tests resilient to minor implementation changes using robust selectors?**  
   _Flawed Test Logic_ · flagged 5 times across 3 PRs
19. [ ] **Are regression and behavior-specific tests added for the 'disabled agent' state?**  
   _Missing Test Coverage_ · flagged 5 times across 2 PRs
20. [ ] **Does the API specification enforce correct data types and value constraints?**  
   _API Design and Contracts_ · flagged 5 times across 2 PRs
21. [ ] **Are all edge cases handled correctly to prevent budget overruns?**  
   _Correctness and Logic Bugs_ · flagged 5 times across 2 PRs
22. [ ] **Are explicit waits or polling mechanisms used for asynchronous operations?**  
   _Flawed Test Logic_ · flagged 4 times across 4 PRs
23. [ ] **Is agent creation, cleanup, and request processing logic robust?**  
   _Correctness and Logic Bugs_ · flagged 4 times across 3 PRs
24. [ ] **Is workflow state always consistent after filtering, publishing, and tracking?**  
   _Correctness and Logic Bugs_ · flagged 4 times across 3 PRs
25. [ ] **Is the entire OAuth flow robust with proper validation and state management?**  
   _Correctness and Logic Bugs_ · flagged 4 times across 3 PRs
